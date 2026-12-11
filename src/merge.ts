// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/merge.cc.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import { crossCorrelationWithAutoShift } from "./cross-correlation.ts";
import { DspHelper, downsampleFilter } from "./dsp-helper.ts";
import type { Expand } from "./expand.ts";
import {
	dotProductWithScale,
	downsampleFast,
	maxAbsValueW16,
	maxAbsValueW32,
	normW32,
	shiftW32,
	sqrtFloor,
	toInt16,
	vectorBitShiftW32ToW16,
	WORD32_MAX,
} from "./spl.ts";
import type { SyncBuffer } from "./sync-buffer.ts";

const MAX_SAMPLE_RATE = 48000;
// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/merge.h#62
const EXPAND_DOWNSAMP_LENGTH = 100;
const INPUT_DOWNSAMP_LENGTH = 40;
const MAX_CORRELATION_LENGTH = 60;
const MAX_OLD_LENGTH = (210 * MAX_SAMPLE_RATE) / 8000;

export class Merge {
	protected readonly fsHz: number;
	protected readonly numChannels: number;

	readonly #fsMult: number;
	readonly #timestampsPerCall: number;
	readonly #expand: Expand;
	readonly #syncBuffer: SyncBuffer;
	readonly #expandedDownsampled = new Int16Array(EXPAND_DOWNSAMP_LENGTH);
	readonly #inputDownsampled = new Int16Array(INPUT_DOWNSAMP_LENGTH);
	readonly #expanded: AudioMultiVector;
	#tempData = new Int16Array(0);

	constructor(fsHz: number, numChannels: number, expand: Expand, syncBuffer: SyncBuffer) {
		if (!(numChannels > 0)) {
			throw new RangeError("Merge needs at least one channel");
		}
		this.fsHz = fsHz;
		this.numChannels = numChannels;
		this.#fsMult = fsHz === 44100 ? fsHz / 8000 : Math.trunc(fsHz / 8000);
		this.#timestampsPerCall = Math.trunc(fsHz / 100);
		this.#expand = expand;
		this.#syncBuffer = syncBuffer;
		this.#expanded = new AudioMultiVector(numChannels);
	}

	// Joins decoded audio to the pending concealment. The prefix replaces the borrowed sync-buffer samples.
	// The remaining samples go into an empty output with matching channels. Returns that length per channel.
	process(input: Int16Array, inputLength: number, output: AudioMultiVector): number {
		if (inputLength === 0) {
			return 0;
		}

		const { expandedLength, oldLength, expandPeriod } = this.#getExpandedSignal();

		const inputVector = new AudioMultiVector(this.numChannels);
		inputVector.pushBackInterleaved(input.subarray(0, inputLength));
		const inputLengthPerChannel = inputVector.size;

		let bestCorrelationIndex = 0;
		let outputLength = 0;

		const inputChannel = new Int16Array(inputLengthPerChannel);
		const expandedChannel = new Int16Array(expandedLength);
		for (let channel = 0; channel < this.numChannels; ++channel) {
			inputVector.channel(channel).copyTo(inputLengthPerChannel, 0, inputChannel);
			this.#expanded.channel(channel).copyTo(expandedLength, 0, expandedChannel);

			const newMuteFactor = Math.min(16384, this.#signalScaling(inputChannel, inputLengthPerChannel, expandedChannel));

			if (channel === 0) {
				this.#downsample(inputChannel, inputLengthPerChannel, expandedChannel, expandedLength);

				bestCorrelationIndex = this.#correlateAndPeakSearch(oldLength, inputLengthPerChannel, expandPeriod);
			}

			this.#resizeTempData(inputLengthPerChannel + bestCorrelationIndex);
			const tempData = this.#tempData;
			const decodedOutput = tempData.subarray(bestCorrelationIndex);

			// A negative remaining length corresponds to an unsigned wrap in NetEq, so the full window applies.
			const expandedLeft = expandedLength - bestCorrelationIndex;
			const maxInterpolationLength = Math.round(MAX_CORRELATION_LENGTH * this.#fsMult);
			const interpolationLength = Math.min(
				maxInterpolationLength,
				expandedLeft < 0 ? maxInterpolationLength : expandedLeft,
				inputLengthPerChannel,
			);

			let muteFactor = Math.max(this.#expand.muteFactor(channel), newMuteFactor);

			if (muteFactor < 16384) {
				const backToFullscaleInc = Math.trunc(((16384 - muteFactor) << 6) / inputLengthPerChannel);
				const increment = Math.max(Math.trunc(4194 / this.#fsMult), backToFullscaleInc);
				muteFactor = toInt16(DspHelper.rampSignal(inputChannel, interpolationLength, muteFactor, increment));
				DspHelper.unmuteSignal(
					inputChannel.subarray(interpolationLength),
					inputLengthPerChannel - interpolationLength,
					muteFactor,
					increment,
					decodedOutput.subarray(interpolationLength),
				);
			} else {
				decodedOutput.set(inputChannel.subarray(interpolationLength, inputLengthPerChannel), interpolationLength);
			}

			const increment = toInt16(Math.trunc(16384 / (interpolationLength + 1)));
			const localMuteFactor = toInt16(16384 - increment);
			tempData.set(expandedChannel.subarray(0, bestCorrelationIndex), 0);
			DspHelper.crossFade(
				expandedChannel.subarray(bestCorrelationIndex),
				inputChannel,
				interpolationLength,
				localMuteFactor,
				increment,
				decodedOutput,
			);

			outputLength = bestCorrelationIndex + inputLengthPerChannel;
			if (channel === 0) {
				output.assertSize(outputLength);
			}
			output.channel(channel).overwriteAt(tempData, outputLength, 0);
		}

		this.#syncBuffer.replaceAtIndex(output, oldLength, this.#syncBuffer.nextIndex);
		output.popFront(oldLength);

		return outputLength - oldLength;
	}

	requiredFutureSamples(): number {
		return this.#timestampsPerCall * this.numChannels;
	}

	#getExpandedSignal() {
		let oldLength = this.#syncBuffer.futureLength;
		this.#expand.setParametersForMergeAfterExpand();

		if (oldLength >= MAX_OLD_LENGTH) {
			const lengthDiff = oldLength - MAX_OLD_LENGTH;
			this.#syncBuffer.insertZerosAtIndex(lengthDiff, this.#syncBuffer.nextIndex);
			oldLength = MAX_OLD_LENGTH;
		}

		const expandedTemp = new AudioMultiVector(this.numChannels);
		this.#expand.process(expandedTemp);
		const expandPeriod = expandedTemp.size;

		this.#expanded.clear();
		this.#expanded.pushBackFromIndex(this.#syncBuffer, this.#syncBuffer.nextIndex);
		const requiredLength = Math.round((120 + 80 + 2) * this.#fsMult);
		if (this.#expanded.size < requiredLength) {
			while (this.#expanded.size < requiredLength) {
				this.#expanded.pushBack(expandedTemp);
			}
			this.#expanded.popBack(this.#expanded.size - requiredLength);
		}
		const expandedLength = this.fsHz === 44100 ? this.#expanded.size : requiredLength;
		return { expandedLength, oldLength, expandPeriod };
	}

	// Initial decoded gain is the RMS ratio of concealed to decoded audio, capped at unity (Q14).
	#signalScaling(input: Int16Array, inputLength: number, expandedSignal: Int16Array) {
		const modInputLength = Math.min(Math.round(64 * this.#fsMult), inputLength);
		const expandedMax = maxAbsValueW16(expandedSignal, modInputLength);
		let factor = Math.trunc((expandedMax * expandedMax) / Math.trunc(WORD32_MAX / modInputLength));
		const expandedShift = factor === 0 ? 0 : 31 - normW32(factor);
		let energyExpanded = dotProductWithScale(expandedSignal, expandedSignal, modInputLength, expandedShift);

		const inputMax = maxAbsValueW16(input, modInputLength);
		factor = Math.trunc((inputMax * inputMax) / Math.trunc(WORD32_MAX / modInputLength));
		const inputShift = factor === 0 ? 0 : 31 - normW32(factor);
		let energyInput = dotProductWithScale(input, input, modInputLength, inputShift);

		if (inputShift > expandedShift) {
			energyExpanded = energyExpanded >> (inputShift - expandedShift);
		} else {
			energyInput = energyInput >> (expandedShift - inputShift);
		}

		let muteFactor: number;
		if (energyInput > energyExpanded) {
			const tempShift = toInt16(normW32(energyInput) - 17);
			energyInput = shiftW32(energyInput, tempShift);
			energyExpanded = shiftW32(energyExpanded, tempShift + 14);
			muteFactor = toInt16(sqrtFloor(Math.trunc(energyExpanded / energyInput) << 14));
		} else {
			muteFactor = 16384;
		}

		return muteFactor;
	}

	#downsample(input: Int16Array, inputLength: number, expandedSignal: Int16Array, expandedLength: number) {
		if (this.fsHz === 44100) {
			DspHelper.downsampleTo4kHz(
				expandedSignal,
				expandedLength,
				EXPAND_DOWNSAMP_LENGTH,
				this.fsHz,
				false,
				this.#expandedDownsampled,
			);
			const outputLength = Math.min(INPUT_DOWNSAMP_LENGTH, Math.ceil((inputLength * 4000) / this.fsHz));
			DspHelper.downsampleTo4kHz(input, inputLength, outputLength, this.fsHz, false, this.#inputDownsampled);
			this.#inputDownsampled.fill(0, outputLength);
			return;
		}
		const filterCoefficients = downsampleFilter(this.fsHz) ?? DspHelper.DOWNSAMPLE_48KHZ_TBL;
		const decimationFactor = Math.trunc(this.fsHz / 4000);
		const signalOffset = filterCoefficients.length - 1;
		downsampleFast(
			expandedSignal.subarray(signalOffset),
			expandedLength - signalOffset,
			this.#expandedDownsampled,
			EXPAND_DOWNSAMP_LENGTH,
			filterCoefficients,
			filterCoefficients.length,
			decimationFactor,
			0,
		);
		const available = Math.max(0, inputLength - signalOffset);
		const outputLength =
			inputLength <= this.#timestampsPerCall ? Math.trunc(available / decimationFactor) : INPUT_DOWNSAMP_LENGTH;
		if (outputLength > 0) {
			downsampleFast(
				input.subarray(signalOffset),
				available,
				this.#inputDownsampled,
				outputLength,
				filterCoefficients,
				filterCoefficients.length,
				decimationFactor,
				0,
			);
		}
		this.#inputDownsampled.fill(0, outputLength);
	}

	#correlateAndPeakSearch(startPosition: number, inputLength: number, expandPeriod: number) {
		const maxCorrLength = MAX_CORRELATION_LENGTH;
		const stopPositionDownsamp = Math.min(maxCorrLength, Math.trunc(this.#expand.maxLag / (this.#fsMult * 2)) + 1);

		const correlation = new Int32Array(MAX_CORRELATION_LENGTH);
		crossCorrelationWithAutoShift(
			this.#inputDownsampled,
			this.#expandedDownsampled,
			INPUT_DOWNSAMP_LENGTH,
			stopPositionDownsamp,
			1,
			correlation,
		);

		const padLength = this.#expand.overlapLength - 1;
		const correlationBufferSize = 2 * padLength + MAX_CORRELATION_LENGTH + 1;
		const correlation16 = new Int16Array(correlationBufferSize);
		const correlationPtr = correlation16.subarray(padLength);
		const maxCorrelation = maxAbsValueW32(correlation, stopPositionDownsamp);
		const normShift = Math.max(0, 17 - normW32(maxCorrelation));
		vectorBitShiftW32ToW16(correlationPtr, stopPositionDownsamp, correlation, normShift);

		let startIndex = this.#timestampsPerCall + this.#expand.overlapLength;
		startIndex = Math.max(startPosition, startIndex);
		startIndex = inputLength > startIndex ? 0 : startIndex - inputLength;
		if (this.fsHz === 44100) {
			// The first admissible lag can fall between analysis samples. Search the
			// absolute 4 kHz lags so rounding happens only once in the native clock.
			const firstLag = Math.ceil((startIndex * 4000) / this.fsHz);
			if (firstLag >= stopPositionDownsamp) {
				return startIndex;
			}
			const peak = [0];
			DspHelper.peakDetection(
				correlationPtr.subarray(firstLag),
				stopPositionDownsamp - firstLag,
				1,
				this.#fsMult,
				peak,
				[0],
				firstLag,
			);
			return Math.max(startIndex, peak[0] ?? 0);
		}
		const startIndexDownsamp = Math.trunc(startIndex / (this.#fsMult * 2));

		// A negative room corresponds to an unsigned wrap in NetEq, leaving the search length uncapped.
		const room = MAX_CORRELATION_LENGTH + padLength - startIndexDownsamp;
		const modifiedStopPos = room < 0 ? stopPositionDownsamp : Math.min(stopPositionDownsamp, room);
		const bestCorrelationIndex = [0];
		const bestCorrelation = [0];
		const numCorrelationCandidates = 1;
		DspHelper.peakDetection(
			correlationPtr.subarray(startIndexDownsamp),
			modifiedStopPos,
			numCorrelationCandidates,
			this.#fsMult,
			bestCorrelationIndex,
			bestCorrelation,
		);
		let bestIndex = (bestCorrelationIndex[0] ?? 0) + startIndex;

		while (
			bestIndex + inputLength < this.#timestampsPerCall + this.#expand.overlapLength ||
			bestIndex + inputLength < startPosition
		) {
			bestIndex += expandPeriod;
		}
		return bestIndex;
	}

	#resizeTempData(length: number) {
		if (length === this.#tempData.length) {
			return;
		}
		const resized = new Int16Array(length);
		resized.set(this.#tempData.subarray(0, length));
		this.#tempData = resized;
	}
}
