// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/buffer_level_filter.cc.

const INT32_MAX = 2 ** 31 - 1;
const INT32_MIN = -(2 ** 31);

const DEFAULT_LEVEL_FACTOR_Q8 = 253;

const saturateInt32 = (value: number) => Math.min(INT32_MAX, Math.max(INT32_MIN, value));

export class BufferLevelFilter {
	#levelFactorQ8 = DEFAULT_LEVEL_FACTOR_Q8;
	#filteredLevelQ8 = 0;

	constructor() {
		this.reset();
	}

	reset() {
		this.#filteredLevelQ8 = 0;
		this.#levelFactorQ8 = DEFAULT_LEVEL_FACTOR_Q8;
	}

	// A positive stretch correction counts samples removed by acceleration. Expansion adds samples.
	update(bufferSizeSamples: number, timeStretchedSamples: number) {
		// The product can exceed 32 bits, so a JavaScript bitwise shift would truncate it.
		const filteredCurrentLevel =
			Math.floor((this.#levelFactorQ8 * this.#filteredLevelQ8) / 256) + (256 - this.#levelFactorQ8) * bufferSizeSamples;
		this.#filteredLevelQ8 = saturateInt32(Math.max(0, filteredCurrentLevel - (timeStretchedSamples | 0) * 256));
	}

	setFilteredBufferLevel(bufferSizeSamples: number) {
		this.#filteredLevelQ8 = saturateInt32((bufferSizeSamples | 0) * 256);
	}

	setTargetBufferLevel(targetBufferLevelMs: number) {
		// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/buffer_level_filter.cc#52
		if (targetBufferLevelMs <= 20) {
			this.#levelFactorQ8 = 251;
		} else if (targetBufferLevelMs <= 60) {
			this.#levelFactorQ8 = 252;
		} else if (targetBufferLevelMs <= 140) {
			this.#levelFactorQ8 = 253;
		} else {
			this.#levelFactorQ8 = 254;
		}
	}

	get filteredCurrentLevel() {
		return Math.floor((this.#filteredLevelQ8 + 128) / 256);
	}
}
