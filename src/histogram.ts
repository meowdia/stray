// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2019 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/histogram.cc.

const Q15 = 1 << 15;
const Q30 = 1 << 30;

// Exponentially weighted histogram with Q30 bucket probabilities and a Q15 decay factor.
export class Histogram {
	readonly #buckets: number[];
	#forgetFactor = 0;
	readonly #baseForgetFactor: number;
	#addCount = 0;
	readonly #startForgetWeight: number | undefined;

	constructor(buckets: number, forgetFactor: number, startForgetWeight?: number) {
		this.#buckets = new Array<number>(buckets).fill(0);
		this.#baseForgetFactor = forgetFactor;
		this.#startForgetWeight = startForgetWeight;
	}

	get buckets(): readonly number[] {
		return this.#buckets;
	}

	get forgetFactor() {
		return this.#forgetFactor;
	}

	get numBuckets() {
		return this.#buckets.length;
	}

	// Seed the buckets with a geometric distribution whose mass halves with each bucket.
	reset() {
		// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/histogram.cc#135
		let probability = 0x4002;
		for (let i = 0; i < this.#buckets.length; i++) {
			probability >>= 1;
			this.#buckets[i] = probability * 65536;
		}
		this.#forgetFactor = 0;
		this.#addCount = 0;
	}

	add(value: number) {
		let sum = 0;
		for (let i = 0; i < this.#buckets.length; i++) {
			const bucket = Math.floor(((this.#buckets[i] ?? 0) * this.#forgetFactor) / Q15);
			this.#buckets[i] = bucket;
			sum += bucket;
		}
		const weight = (Q15 - this.#forgetFactor) * Q15;
		this.#buckets[value] = (this.#buckets[value] ?? 0) + weight;
		sum += weight;

		// Distribute rounding error across buckets to keep their total probability at one.
		sum -= Q30;
		const sign = sum > 0 ? -1 : 1;
		for (let i = 0; i < this.#buckets.length && sum !== 0; i++) {
			const bucket = this.#buckets[i] ?? 0;
			const correction = sign * Math.min(Math.abs(sum), bucket >> 4);
			this.#buckets[i] = bucket + correction;
			sum += correction;
		}

		this.#addCount++;
		if (this.#startForgetWeight === undefined) {
			this.#forgetFactor += (this.#baseForgetFactor - this.#forgetFactor + 3) >> 2;
		} else if (this.#forgetFactor !== this.#baseForgetFactor) {
			const factor = Math.trunc(Q15 * (1 - this.#startForgetWeight / (this.#addCount + 1)));
			this.#forgetFactor = Math.max(0, Math.min(this.#baseForgetFactor, factor));
		}
	}

	// First bucket whose cumulative probability reaches the requested Q30 quantile.
	quantile(probability: number) {
		const inverse = Q30 - probability;
		let index = 0;
		let sum = Q30 - (this.#buckets[0] ?? 0);
		while (sum > inverse && index < this.#buckets.length - 1) {
			index++;
			sum -= this.#buckets[index] ?? 0;
		}
		return index;
	}
}
