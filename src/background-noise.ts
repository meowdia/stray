// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/background_noise.cc.

import type { AudioMultiVector } from "./audio-multi-vector.ts";
import { crossCorrelationWithAutoShift } from "./cross-correlation.ts";
import {
	affineTransformVector,
	dotProductWithScale,
	filterARFastQ12,
	filterMAFastQ12,
	levinsonDurbin,
	normW32,
	shiftW32,
	sqrtFloor,
	toInt16,
} from "./spl.ts";

const MAX_LPC_ORDER = 8;
const MAX_SAMPLE_RATE = 48000;
// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/background_noise.h#84
const THRESHOLD_INCREMENT = 229;
const VEC_LEN = 256;
const LOG_VEC_LEN = 8;
const RESIDUAL_LENGTH = 64;
const LOG_RESIDUAL_LENGTH = 6;

const INITIAL_ESTIMATE = {
	energy: 2500,
	maxEnergy: 0,
	energyUpdateThreshold: 500000,
	lowEnergyUpdateThreshold: 0,
	muteFactor: 0,
	scale: 20000,
	scaleShift: 24,
};

function createChannelParameters() {
	const filter = new Int16Array(MAX_LPC_ORDER + 1);
	filter[0] = 4096;
	return { ...INITIAL_ESTIMATE, filter, filterState: new Int16Array(MAX_LPC_ORDER) };
}

type ChannelParameters = ReturnType<typeof createChannelParameters>;

export class BackgroundNoise {
	static readonly MAX_LPC_ORDER = MAX_LPC_ORDER;

	readonly #channelParameters: readonly ChannelParameters[];
	#initialized = false;
	readonly #scaledRandomVector = new Int16Array((MAX_SAMPLE_RATE / 8000) * 125);

	constructor(numChannels: number) {
		this.#channelParameters = Array.from({ length: numChannels }, createChannelParameters);
		this.reset();
	}

	reset() {
		this.#initialized = false;
		for (const parameters of this.#channelParameters) {
			Object.assign(parameters, INITIAL_ESTIMATE);
			parameters.filterState.fill(0);
			parameters.filter.fill(0);
			parameters.filter[0] = 4096;
		}
	}

	// Fits each channel using its last 256 samples. A nonpositive lag-zero correlation or an
	// unstable filter ends the update early. Returns true if any channel saved a new estimate.
	update(syncBuffer: AudioMultiVector) {
		let filterParamsSaved = false;
		const autoCorrelation = new Int32Array(MAX_LPC_ORDER + 1);
		const filterOutput = new Int16Array(MAX_LPC_ORDER + RESIDUAL_LENGTH);
		const reflectionCoefficients = new Int16Array(MAX_LPC_ORDER);
		const lpcCoefficients = new Int16Array(MAX_LPC_ORDER + 1);

		for (const [channelIx, parameters] of this.#channelParameters.entries()) {
			// Negative correlation lags read the zero prefix as signal history.
			const tempSignalArray = new Int16Array(VEC_LEN + MAX_LPC_ORDER);
			const tempSignal = tempSignalArray.subarray(MAX_LPC_ORDER);
			syncBuffer.channel(channelIx).copyTo(VEC_LEN, syncBuffer.size - VEC_LEN, tempSignal);
			const sampleEnergy = this.#calculateAutoCorrelation(tempSignal, VEC_LEN, autoCorrelation);

			if (sampleEnergy < parameters.energyUpdateThreshold) {
				if ((autoCorrelation[0] ?? 0) <= 0) {
					return filterParamsSaved;
				}

				parameters.energyUpdateThreshold = Math.max(sampleEnergy, 1);
				parameters.lowEnergyUpdateThreshold = 0;

				if (levinsonDurbin(autoCorrelation, lpcCoefficients, reflectionCoefficients, MAX_LPC_ORDER) !== 1) {
					return filterParamsSaved;
				}

				filterMAFastQ12(
					tempSignal.subarray(VEC_LEN - RESIDUAL_LENGTH),
					filterOutput,
					lpcCoefficients,
					MAX_LPC_ORDER + 1,
					RESIDUAL_LENGTH,
				);
				const residualEnergy = dotProductWithScale(filterOutput, filterOutput, RESIDUAL_LENGTH, 0);

				// A high residual-to-input energy ratio indicates a sufficiently flat spectrum.
				if (sampleEnergy > 0 && 5 * residualEnergy >= 16 * sampleEnergy) {
					this.#saveParameters(
						parameters,
						lpcCoefficients,
						tempSignal.subarray(VEC_LEN - MAX_LPC_ORDER),
						sampleEnergy,
						residualEnergy,
					);
					filterParamsSaved = true;
				}
			} else {
				this.#incrementEnergyThreshold(parameters, sampleEnergy);
			}
		}
		return filterParamsSaved;
	}

	// Reserve MAX_LPC_ORDER samples for filter history before the 1–750 output samples.
	// The output is silent until the first noise estimate.
	generateBackgroundNoise(
		randomVector: Int16Array,
		channel: number,
		_muteSlope: number,
		_tooManyExpands: boolean,
		numNoiseSamples: number,
		buffer: Int16Array,
	) {
		const scaledRandomVector = this.#scaledRandomVector;
		const noiseSamples = buffer.subarray(MAX_LPC_ORDER);
		if (!this.#initialized) {
			noiseSamples.fill(0, 0, numNoiseSamples);
			return;
		}
		buffer.set(this.filterState(channel), 0);

		const scaleShift = this.scaleShift(channel);
		const dcOffset = scaleShift > 1 ? 1 << (scaleShift - 1) : 0;

		affineTransformVector(scaledRandomVector, randomVector, this.scale(channel), dcOffset, scaleShift, numNoiseSamples);

		filterARFastQ12(scaledRandomVector, noiseSamples, this.filter(channel), MAX_LPC_ORDER + 1, numNoiseSamples);

		this.setFilterState(channel, buffer.subarray(numNoiseSamples, numNoiseSamples + MAX_LPC_ORDER));

		const muteFactor = this.muteFactor(channel);
		if (muteFactor < 16384) {
			affineTransformVector(noiseSamples, noiseSamples, muteFactor, 8192, 14, numNoiseSamples);
		}
		this.setMuteFactor(channel, muteFactor);
	}

	energy(channel: number) {
		return this.#parameters(channel).energy;
	}

	setMuteFactor(channel: number, value: number) {
		this.#parameters(channel).muteFactor = toInt16(value);
	}

	muteFactor(channel: number) {
		return this.#parameters(channel).muteFactor;
	}

	// Treat the returned Q12 coefficient array as read-only. It belongs to the active filter.
	filter(channel: number) {
		return this.#parameters(channel).filter;
	}

	filterState(channel: number) {
		return this.#parameters(channel).filterState;
	}

	setFilterState(channel: number, input: Int16Array) {
		const length = Math.min(input.length, MAX_LPC_ORDER);
		this.#parameters(channel).filterState.set(input.subarray(0, length));
	}

	scale(channel: number) {
		return this.#parameters(channel).scale;
	}

	scaleShift(channel: number) {
		return this.#parameters(channel).scaleShift;
	}

	get initialized() {
		return this.#initialized;
	}

	#parameters(channel: number) {
		const parameters = this.#channelParameters[channel];
		if (!parameters) {
			throw new RangeError(`There is no channel ${channel}`);
		}
		return parameters;
	}

	#calculateAutoCorrelation(signal: Int16Array, length: number, autoCorrelation: Int32Array) {
		const correlationStep = -1;
		const correlationScale = crossCorrelationWithAutoShift(
			signal,
			signal,
			length,
			MAX_LPC_ORDER + 1,
			correlationStep,
			autoCorrelation,
		);
		const energySampleShift = LOG_VEC_LEN - correlationScale;
		return (autoCorrelation[0] ?? 0) >> energySampleShift;
	}

	// Accumulate the Q16 increment in parts to preserve fractional bits and 32-bit rounding.
	#incrementEnergyThreshold(parameters: ChannelParameters, sampleEnergy: number) {
		let tempEnergy = (THRESHOLD_INCREMENT * parameters.lowEnergyUpdateThreshold) >> 16;
		tempEnergy += THRESHOLD_INCREMENT * (parameters.energyUpdateThreshold & 0xff);
		tempEnergy += (THRESHOLD_INCREMENT * ((parameters.energyUpdateThreshold >> 8) & 0xff)) << 8;
		parameters.lowEnergyUpdateThreshold = (parameters.lowEnergyUpdateThreshold + tempEnergy) | 0;

		parameters.energyUpdateThreshold =
			(parameters.energyUpdateThreshold + THRESHOLD_INCREMENT * (parameters.energyUpdateThreshold >> 16)) | 0;
		parameters.energyUpdateThreshold =
			(parameters.energyUpdateThreshold + (parameters.lowEnergyUpdateThreshold >> 16)) | 0;
		parameters.lowEnergyUpdateThreshold = parameters.lowEnergyUpdateThreshold & 0xffff;

		parameters.maxEnergy = parameters.maxEnergy - (parameters.maxEnergy >> 10);
		if (sampleEnergy > parameters.maxEnergy) {
			parameters.maxEnergy = sampleEnergy;
		}

		// Keep the threshold within 60 dB of the peak energy.
		const energyUpdateThreshold = (parameters.maxEnergy + 524288) >> 20;
		if (energyUpdateThreshold > parameters.energyUpdateThreshold) {
			parameters.energyUpdateThreshold = energyUpdateThreshold;
		}
	}

	#saveParameters(
		parameters: ChannelParameters,
		lpcCoefficients: Int16Array,
		filterState: Int16Array,
		sampleEnergy: number,
		residualEnergy: number,
	) {
		parameters.filter.set(lpcCoefficients.subarray(0, MAX_LPC_ORDER + 1));
		parameters.filterState.set(filterState.subarray(0, MAX_LPC_ORDER));
		parameters.energy = Math.max(sampleEnergy, 1);
		parameters.energyUpdateThreshold = parameters.energy;
		parameters.lowEnergyUpdateThreshold = 0;

		// Use an even shift so the square-root scale is an integer power of two.
		let normShift = normW32(residualEnergy) - 1;
		if (normShift & 0x1) {
			normShift -= 1;
		}
		residualEnergy = shiftW32(residualEnergy, normShift);

		parameters.scale = toInt16(sqrtFloor(residualEnergy));
		parameters.scaleShift = 13 + Math.trunc((LOG_RESIDUAL_LENGTH + normShift) / 2);

		this.#initialized = true;
	}
}
