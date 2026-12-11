// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/time_stretch.cc.

import type { AudioMultiVector } from "./audio-multi-vector.ts";
import type { BackgroundNoise } from "./background-noise.ts";
import { crossCorrelationWithAutoShift } from "./cross-correlation.ts";
import { DspHelper } from "./dsp-helper.ts";
import { SAMPLE_RATES } from "./sample-rate.ts";
import {
	divW32W16,
	dotProductWithScale,
	maxAbsValueW16,
	maxAbsValueW32,
	normW32,
	shiftW32,
	sqrtFloor,
	toInt16,
	vectorBitShiftW32ToW16,
	WORD32_MAX,
	WORD32_MIN,
} from "./spl.ts";

export type StretchReturnCode = "success" | "successLowEnergy" | "noStretch" | "error";

// lengthChange counts samples per channel in one pitch period, or zero when no stretch occurs.
export interface StretchResult {
	returnCode: StretchReturnCode;
	lengthChange: number;
}

export const SAMPLES_15_MS_AT_8_KHZ = 120;
export const MIN_INPUT_AT_8_KHZ = 2 * SAMPLES_15_MS_AT_8_KHZ - 1;

export function stretchMidpoint(fsMult: number) {
	return Math.round(SAMPLES_15_MS_AT_8_KHZ * fsMult);
}

// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/time_stretch.h#85
const CORRELATION_LEN = 50;
const LOG_CORRELATION_LEN = 6;
const MIN_LAG = 10;
const MAX_LAG = 60;
const DOWNSAMPLED_LEN = CORRELATION_LEN + MAX_LAG;
// 0.9 in Q14.
const CORRELATION_THRESHOLD = 14746;
const REF_CHANNEL = 0;

export abstract class TimeStretch {
	protected static readonly CORRELATION_LEN = CORRELATION_LEN;
	protected static readonly LOG_CORRELATION_LEN = LOG_CORRELATION_LEN;
	protected static readonly MIN_LAG = MIN_LAG;
	protected static readonly MAX_LAG = MAX_LAG;
	protected static readonly DOWNSAMPLED_LEN = DOWNSAMPLED_LEN;
	protected static readonly CORRELATION_THRESHOLD = CORRELATION_THRESHOLD;
	protected static readonly REF_CHANNEL = REF_CHANNEL;

	protected readonly sampleRateHz: number;
	protected readonly fsMult: number;
	protected readonly numChannels: number;
	protected readonly backgroundNoise: BackgroundNoise;
	protected maxInputValue = 0;
	protected readonly downsampledInput = new Int16Array(DOWNSAMPLED_LEN);
	protected readonly autoCorrelation = new Int16Array(CORRELATION_LEN + 1);

	constructor(sampleRateHz: number, numChannels: number, backgroundNoise: BackgroundNoise) {
		if (!SAMPLE_RATES.includes(sampleRateHz)) {
			throw new RangeError(`Time stretching requires one of ${SAMPLE_RATES.join(", ")} Hz`);
		}
		if (!(numChannels > 0)) {
			throw new RangeError(`Time stretching needs at least one channel, not ${numChannels}`);
		}
		this.sampleRateHz = sampleRateHz;
		this.fsMult = sampleRateHz / 8000;
		this.numChannels = numChannels;
		this.backgroundNoise = backgroundNoise;
	}

	// The analysis window needs at least 239 samples per channel at 8 kHz, scaled to the input rate.
	timeStretchProcess(
		input: Int16Array,
		inputLength: number,
		fastMode: boolean,
		output: AudioMultiVector,
	): StretchResult {
		const signalLen = Math.trunc(inputLength / this.numChannels);
		let signal = input;
		if (this.numChannels > 1) {
			signal = new Int16Array(signalLen);
			for (let i = 0; i < signalLen; ++i) {
				signal[i] = input[REF_CHANNEL + i * this.numChannels] ?? 0;
			}
		}

		this.maxInputValue = maxAbsValueW16(signal, signalLen);

		DspHelper.downsampleTo4kHz(signal, signalLen, DOWNSAMPLED_LEN, this.sampleRateHz, true, this.downsampledInput);
		this.#autoCorrelation();

		const NUM_PEAKS = 1;
		const peak = [0];
		const peakValue = [0];
		DspHelper.peakDetection(this.autoCorrelation, CORRELATION_LEN, NUM_PEAKS, this.fsMult, peak, peakValue, MIN_LAG);
		let peakIndex = peak[0] ?? 0;

		let scaling = 31 - normW32(this.maxInputValue * this.maxInputValue) - normW32(peakIndex);
		scaling = Math.max(0, scaling);

		const midpoint = stretchMidpoint(this.fsMult);
		const vec1 = signal.subarray(midpoint - peakIndex);
		const vec2 = signal.subarray(midpoint);
		const vec1Energy = dotProductWithScale(vec1, vec1, peakIndex, scaling);
		const vec2Energy = dotProductWithScale(vec2, vec2, peakIndex, scaling);
		let crossCorr = dotProductWithScale(vec1, vec2, peakIndex, scaling);

		const activeSpeech = this.speechDetection(vec1Energy, vec2Energy, peakIndex, scaling);

		let bestCorrelation: number;
		if (!activeSpeech) {
			({ bestCorrelation, peakIndex } = this.setParametersForPassiveSpeech(signalLen, peakIndex));
		} else {
			let energy1Scale = Math.max(0, 16 - normW32(vec1Energy));
			const energy2Scale = Math.max(0, 16 - normW32(vec2Energy));

			// An even total shift leaves an integer scale after the square root.
			if ((energy1Scale + energy2Scale) & 1) {
				energy1Scale += 1;
			}

			const vec1EnergyInt16 = toInt16(vec1Energy >> energy1Scale);
			const vec2EnergyInt16 = toInt16(vec2Energy >> energy2Scale);

			const sqrtEnergyProd = toInt16(sqrtFloor(vec1EnergyInt16 * vec2EnergyInt16));

			const tempScale = 14 - (energy1Scale + energy2Scale) / 2;
			crossCorr = shiftW32(crossCorr, tempScale);
			crossCorr = Math.max(0, crossCorr);
			// Division by zero returns INT32_MAX, which wraps to -1 in the 16-bit result.
			bestCorrelation = toInt16(divW32W16(crossCorr, sqrtEnergyProd));
			bestCorrelation = Math.min(16384, bestCorrelation);
		}

		const returnCode = this.checkCriteriaAndStretch(
			input,
			inputLength,
			peakIndex,
			bestCorrelation,
			activeSpeech,
			fastMode,
			output,
		);
		switch (returnCode) {
			case "success":
			case "successLowEnergy":
				return { returnCode, lengthChange: peakIndex };
			case "noStretch":
			case "error":
				return { returnCode, lengthChange: 0 };
		}
	}

	protected abstract setParametersForPassiveSpeech(
		inputLength: number,
		peakIndex: number,
	): { bestCorrelation: number; peakIndex: number };

	protected abstract checkCriteriaAndStretch(
		input: Int16Array,
		inputLength: number,
		peakIndex: number,
		bestCorrelation: number,
		activeSpeech: boolean,
		fastMode: boolean,
		output: AudioMultiVector,
	): StretchReturnCode;

	#autoCorrelation() {
		const autoCorr = new Int32Array(CORRELATION_LEN);
		crossCorrelationWithAutoShift(
			this.downsampledInput.subarray(MAX_LAG),
			// The negative lag step reads history from the same backing buffer.
			this.downsampledInput.subarray(MAX_LAG - MIN_LAG),
			CORRELATION_LEN,
			MAX_LAG - MIN_LAG,
			-1,
			autoCorr,
		);

		const maxCorr = maxAbsValueW32(autoCorr, CORRELATION_LEN);
		const scaling = Math.max(0, 17 - normW32(maxCorr));
		vectorBitShiftW32ToW16(this.autoCorrelation, CORRELATION_LEN, autoCorr, scaling);
	}

	private speechDetection(vec1Energy: number, vec2Energy: number, peakIndex: number, scaling: number) {
		// Speech must exceed eight times the estimated noise energy per sample.
		let leftSide = Math.min(Math.max(Math.trunc((vec1Energy + vec2Energy) / 16), WORD32_MIN), WORD32_MAX);
		let rightSide: number;
		if (this.backgroundNoise.initialized) {
			rightSide = this.backgroundNoise.energy(REF_CHANNEL);
		} else {
			rightSide = 75000;
		}
		let rightScale = 16 - normW32(rightSide);
		rightScale = Math.max(0, rightScale);
		leftSide = leftSide >> rightScale;
		rightSide = Math.imul(peakIndex, rightSide >> rightScale);

		if (normW32(leftSide) < 2 * scaling) {
			const tempScale = normW32(leftSide);
			leftSide = leftSide << tempScale;
			rightSide = rightSide >> (2 * scaling - tempScale);
		} else {
			leftSide = leftSide << (2 * scaling);
		}
		return leftSide > rightSide;
	}
}
