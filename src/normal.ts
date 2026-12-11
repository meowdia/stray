// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/normal.cc.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import { AudioVector } from "./audio-vector.ts";
import type { BackgroundNoise } from "./background-noise.ts";
import type { Expand } from "./expand.ts";
import type { Mode } from "./neteq-controller.ts";
import { divW32W16, dotProductWithScale, maxAbsValueW16, normW32, shiftW32, sqrtFloor, toInt16 } from "./spl.ts";
import type { StatisticsCalculator } from "./statistics-calculator.ts";

function crossfade(from: AudioVector, to: AudioVector, winLength: number) {
	const winLengthClamped = Math.min(winLength, from.size, to.size);
	if (winLengthClamped === 0) {
		return;
	}
	const winSlopeQ14 = toInt16(Math.trunc((1 << 14) / toInt16(winLengthClamped)));
	let winUpQ14 = 0;
	for (let i = 0; i < winLengthClamped; i++) {
		winUpQ14 = toInt16(winUpQ14 + winSlopeQ14);
		to.set(i, (winUpQ14 * to.get(i) + ((1 << 14) - winUpQ14) * from.get(i) + (1 << 13)) >> 14);
	}
}

export class Normal {
	readonly #fsHz: number;
	readonly #fsMult: number;
	readonly #backgroundNoise: BackgroundNoise;
	readonly #expand: Expand;
	readonly #samplesPerMs: number;
	readonly #statistics: StatisticsCalculator;

	constructor(fsHz: number, backgroundNoise: BackgroundNoise, expand: Expand, statistics: StatisticsCalculator) {
		if (fsHz !== 44100 && !Number.isInteger(fsHz / 1000)) {
			throw new RangeError(`Unsupported normal playout rate of ${fsHz} Hz`);
		}
		this.#fsHz = fsHz;
		this.#fsMult = fsHz === 44100 ? fsHz / 8000 : Math.trunc(fsHz / 8000);
		this.#backgroundNoise = backgroundNoise;
		this.#expand = expand;
		this.#samplesPerMs = Math.round(fsHz / 1000);
		this.#statistics = statistics;
	}

	// Expects an empty output with the input channel count. Returns the number of interleaved
	// samples written, or zero for an incomplete frame.
	process(input: Int16Array, length: number, lastMode: Mode, output: AudioMultiVector): number {
		if (length === 0 || length % output.channels !== 0) {
			output.clear();
			return 0;
		}
		output.pushBackInterleaved(input.subarray(0, length));

		if (lastMode === "codecPlc") {
			this.#statistics.endExpandEvent(this.#fsHz);
		}

		if (lastMode === "expand") {
			this.#expand.setParametersForNormalAfterExpand();

			const expanded = new AudioMultiVector(output.channels);
			this.#expand.process(expanded);
			this.#expand.reset();

			const analysisLength = Math.round(64 * this.#fsMult);
			const energyScale = 30 - normW32(analysisLength);
			const lengthPerChannel = length / output.channels;
			const signal = new Int16Array(lengthPerChannel);
			for (let channelIx = 0; channelIx < output.channels; ++channelIx) {
				const channel = output.channel(channelIx);
				let muteFactor = this.#expand.muteFactor(channelIx);

				channel.copyTo(lengthPerChannel, 0, signal);

				const decodedMax = maxAbsValueW16(signal, lengthPerChannel);
				const energyLength = Math.min(analysisLength, lengthPerChannel);
				const energyShift = Math.max(energyScale - normW32(decodedMax * decodedMax), 0);
				const scaledLength = energyLength >> energyShift;
				const energy =
					scaledLength > 0
						? Math.trunc(dotProductWithScale(signal, signal, energyLength, energyShift) / scaledLength)
						: 0;

				let localMuteFactor = 16384;
				if (energy !== 0 && energy > this.#backgroundNoise.energy(channelIx)) {
					const scaling = normW32(energy) - 16;
					const bgnEnergy = shiftW32(this.#backgroundNoise.energy(channelIx), scaling + 14);
					const energyScaled = toInt16(shiftW32(energy, scaling));
					const ratio = divW32W16(bgnEnergy, energyScaled);
					localMuteFactor = Math.min(localMuteFactor, sqrtFloor(ratio << 14));
				}
				muteFactor = Math.max(muteFactor, toInt16(localMuteFactor));

				const backToFullscaleInc = Math.trunc((16384 - muteFactor) / lengthPerChannel);
				const increment = Math.max(Math.trunc(64 / this.#fsMult), backToFullscaleInc);
				for (let i = 0; i < lengthPerChannel; i++) {
					const scaledSignal = channel.get(i) * muteFactor;
					channel.set(i, (scaledSignal + 8192) >> 14);
					muteFactor = toInt16(Math.min(muteFactor + increment, 16384));
				}

				crossfade(expanded.channel(channelIx), channel, this.#samplesPerMs);
			}
		} else if (lastMode === "rfc3389Cng") {
			// Without a comfort noise decoder, NetEq uses channel zero of the decoded audio for both sides of the fade.
			const cngLength = 48;
			const cngOutput = new Int16Array(cngLength);
			const cngSamples = Math.round(this.#fsMult * 8);
			output.channel(0).copyTo(cngSamples, 0, cngOutput);
			const tempVector = new AudioVector(cngLength);
			tempVector.overwriteAt(cngOutput, cngLength, 0);
			crossfade(tempVector, output.channel(0), this.#samplesPerMs);
		}

		return length;
	}
}
