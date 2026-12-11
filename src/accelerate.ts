// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/accelerate.cc.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import type { BackgroundNoise } from "./background-noise.ts";
import {
	MIN_INPUT_AT_8_KHZ,
	stretchMidpoint,
	type StretchResult,
	type StretchReturnCode,
	TimeStretch,
} from "./time-stretch.ts";

export type { StretchResult, StretchReturnCode } from "./time-stretch.ts";

export class Accelerate extends TimeStretch {
	constructor(sampleRateHz: number, numChannels: number, backgroundNoise: BackgroundNoise) {
		super(sampleRateHz, numChannels, backgroundNoise);
	}

	// Fast mode reports one pitch period even when it removes several.
	process(input: Int16Array, inputLength: number, fastAccelerate: boolean, output: AudioMultiVector): StretchResult {
		if (Math.trunc(inputLength / this.numChannels) < MIN_INPUT_AT_8_KHZ * this.fsMult) {
			output.pushBackInterleaved(input.subarray(0, inputLength));
			return { returnCode: "error", lengthChange: 0 };
		}
		return this.timeStretchProcess(input, inputLength, fastAccelerate, output);
	}

	protected override setParametersForPassiveSpeech(
		_len: number,
		peakIndex: number,
	): { bestCorrelation: number; peakIndex: number } {
		return { bestCorrelation: 0, peakIndex };
	}

	protected override checkCriteriaAndStretch(
		input: Int16Array,
		inputLength: number,
		peakIndex: number,
		bestCorrelation: number,
		activeSpeech: boolean,
		fastMode: boolean,
		output: AudioMultiVector,
	): StretchReturnCode {
		const correlationThreshold = fastMode ? 8192 : TimeStretch.CORRELATION_THRESHOLD;
		if (bestCorrelation > correlationThreshold || !activeSpeech) {
			const numChannels = this.numChannels;
			const samples15Ms = stretchMidpoint(this.fsMult);

			if (fastMode) {
				// A native 30 ms block at 44.1 kHz splits into 662 and 661 samples.
				const limit =
					this.sampleRateHz === 44100
						? Math.min(samples15Ms, Math.trunc(inputLength / numChannels) - samples15Ms)
						: samples15Ms;
				peakIndex = Math.trunc(limit / peakIndex) * peakIndex;
			}

			const cutStart = samples15Ms * numChannels;
			const cutEnd = (samples15Ms + peakIndex) * numChannels;
			output.pushBackInterleaved(input.subarray(0, cutStart));
			const overlap = new AudioMultiVector(numChannels);
			overlap.pushBackInterleaved(input.subarray(cutStart, cutEnd));
			output.crossFade(overlap, peakIndex);
			output.pushBackInterleaved(input.subarray(cutEnd, inputLength));

			return activeSpeech ? "success" : "successLowEnergy";
		}
		output.pushBackInterleaved(input.subarray(0, inputLength));
		return "noStretch";
	}
}
