// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/preemptive_expand.cc.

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

export class PreemptiveExpand extends TimeStretch {
	#oldDataLengthPerChannel = 0;
	readonly #overlapSamples: number;

	constructor(sampleRateHz: number, numChannels: number, backgroundNoise: BackgroundNoise, overlapSamples: number) {
		super(sampleRateHz, numChannels, backgroundNoise);
		this.#overlapSamples = overlapSamples;
	}

	// Appends the processed interleaved audio to output. oldDataLength counts already-played
	// samples per channel, and lengthChange counts samples added per channel.
	process(input: Int16Array, inputLength: number, oldDataLength: number, output: AudioMultiVector): StretchResult {
		this.#oldDataLengthPerChannel = oldDataLength;
		const lengthPerChannel = Math.trunc(inputLength / this.numChannels);
		// The NetEq limit uses unsigned subtraction, so an overlap longer than the input disables this check.
		const newDataLimit = lengthPerChannel - this.#overlapSamples;
		if (lengthPerChannel < MIN_INPUT_AT_8_KHZ * this.fsMult || (newDataLimit >= 0 && oldDataLength >= newDataLimit)) {
			output.pushBackInterleaved(input.subarray(0, inputLength));
			return { returnCode: "error", lengthChange: 0 };
		}
		return this.timeStretchProcess(input, inputLength, false, output);
	}

	protected override setParametersForPassiveSpeech(
		len: number,
		peakIndex: number,
	): { bestCorrelation: number; peakIndex: number } {
		const newData = len - this.#oldDataLengthPerChannel;
		return { bestCorrelation: 0, peakIndex: newData >= 0 ? Math.min(peakIndex, newData) : peakIndex };
	}

	protected override checkCriteriaAndStretch(
		input: Int16Array,
		inputLength: number,
		peakIndex: number,
		bestCorrelation: number,
		activeSpeech: boolean,
		_fastMode: boolean,
		output: AudioMultiVector,
	): StretchReturnCode {
		const numChannels = this.numChannels;
		const samples15Ms = stretchMidpoint(this.fsMult);
		if (
			(bestCorrelation > TimeStretch.CORRELATION_THRESHOLD && this.#oldDataLengthPerChannel <= samples15Ms) ||
			!activeSpeech
		) {
			const unmodifiedLength = Math.max(this.#oldDataLengthPerChannel, samples15Ms);
			output.pushBackInterleaved(input.subarray(0, (unmodifiedLength + peakIndex) * numChannels));
			const overlap = new AudioMultiVector(numChannels);
			overlap.pushBackInterleaved(
				input.subarray((unmodifiedLength - peakIndex) * numChannels, unmodifiedLength * numChannels),
			);
			output.crossFade(overlap, peakIndex);
			output.pushBackInterleaved(input.subarray(unmodifiedLength * numChannels, inputLength));

			return activeSpeech ? "success" : "successLowEnergy";
		}
		output.pushBackInterleaved(input.subarray(0, inputLength));
		return "noStretch";
	}
}
