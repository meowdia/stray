// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2019 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/histogram_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Histogram } from "./histogram.ts";

describe("Histogram", () => {
	it("Initialization", () => {
		const histogram = new Histogram(65, 32440);
		histogram.reset();
		let sum = 0;
		histogram.buckets.forEach((bucket, i) => {
			assert.ok(Math.abs(0.5 ** (i + 1) * 2 ** 30 - bucket) <= 65537);
			sum += bucket;
		});
		assert.equal(sum, 1 << 30);
	});

	it("Add", () => {
		const histogram = new Histogram(10, 32440);
		histogram.reset();
		const before = [...histogram.buckets];
		histogram.add(5);
		const after = histogram.buckets;
		assert.ok((after[5] ?? 0) > (before[5] ?? 0));
		assert.equal(
			after.reduce((sum, bucket) => sum + bucket, 0),
			1 << 30,
		);
	});

	it("ForgetFactor", () => {
		const histogram = new Histogram(10, 32440);
		histogram.reset();
		const before = [...histogram.buckets];
		histogram.add(4);
		histogram.buckets.forEach((bucket, i) => {
			if (i !== 4) {
				assert.ok(bucket < (before[i] ?? 0));
			}
		});
	});

	it("ReachSteadyStateForgetFactor", () => {
		const steady = Math.trunc((1 << 15) * 0.9993);
		const histogram = new Histogram(100, steady, 1.0);
		histogram.reset();
		const n = Math.trunc((1 << 15) / ((1 << 15) - steady));
		for (let i = 0; i < n; i++) {
			histogram.add(0);
		}
		assert.equal(histogram.forgetFactor, steady);
	});

	it("still sums to one after many observations", () => {
		const histogram = new Histogram(100, Math.trunc((1 << 15) * 0.983), 2);
		histogram.reset();
		for (let i = 0; i < 5000; i++) {
			histogram.add((i * 7919) % 100);
			assert.equal(
				histogram.buckets.reduce((sum, bucket) => sum + bucket, 0),
				1 << 30,
			);
		}
	});
});
