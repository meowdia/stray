// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2021 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/underrun_optimizer.cc.

import type { Clock } from "./clock.ts";
import { Histogram } from "./histogram.ts";

export const DELAY_BUCKETS = 100;
export const BUCKET_SIZE_MS = 20;

export class UnderrunOptimizer {
	readonly #clock: Clock;
	readonly #histogram: Histogram;
	readonly #quantile: number;
	readonly #resampleIntervalMs: number | undefined;
	#resampleStart: number | undefined;
	#maxDelayInIntervalMs = 0;
	#optimalDelayMs: number | undefined;

	constructor(
		clock: Clock,
		quantileQ30: number,
		forgetFactorQ15: number,
		startForgetWeight?: number,
		resampleIntervalMs?: number,
	) {
		this.#clock = clock;
		this.#histogram = new Histogram(DELAY_BUCKETS, forgetFactorQ15, startForgetWeight);
		this.#quantile = quantileQ30;
		this.#resampleIntervalMs = resampleIntervalMs;
		this.reset();
	}

	get optimalDelayMs() {
		return this.#optimalDelayMs;
	}

	update(relativeDelayMs: number) {
		let delayMs = relativeDelayMs;
		if (this.#resampleIntervalMs !== undefined) {
			this.#resampleStart ??= this.#clock.now();
			const intervalComplete = Math.trunc(this.#clock.now() - this.#resampleStart) > this.#resampleIntervalMs;
			if (!intervalComplete) {
				this.#maxDelayInIntervalMs = Math.max(this.#maxDelayInIntervalMs, relativeDelayMs);
				return;
			}
			delayMs = this.#maxDelayInIntervalMs;
			this.#resampleStart = this.#clock.now();
			this.#maxDelayInIntervalMs = Math.max(0, relativeDelayMs);
		}
		const index = Math.trunc(delayMs / BUCKET_SIZE_MS);
		if (index < this.#histogram.numBuckets) {
			this.#histogram.add(index);
		}
		this.#optimalDelayMs = (1 + this.#histogram.quantile(this.#quantile)) * BUCKET_SIZE_MS;
	}

	reset() {
		this.#histogram.reset();
		this.#resampleStart = undefined;
		this.#maxDelayInIntervalMs = 0;
		this.#optimalDelayMs = undefined;
	}
}
