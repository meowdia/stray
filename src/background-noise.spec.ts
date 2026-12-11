// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/background_noise_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BackgroundNoise } from "./background-noise.ts";
import { RandomVector } from "./random-vector.ts";
import { SyncBuffer } from "./sync-buffer.ts";

function noise(samples: number, amplitude: number, seed = 1) {
	let state = seed;
	return Int16Array.from({ length: samples }, () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return Math.round((state / 2 ** 32) * 2 * amplitude - amplitude);
	});
}

const meanSquare = (samples: Int16Array) => samples.reduce((sum, s) => sum + s * s, 0) / samples.length;

describe("BackgroundNoise", () => {
	it("CreateAndDestroy", () => {
		new BackgroundNoise(1);
	});

	it("makes zeros until it has an estimate", () => {
		const bgn = new BackgroundNoise(1);
		assert.equal(bgn.initialized, false);
		const buffer = new Int16Array(8 + 80).fill(5);
		const random = new Int16Array(80);
		new RandomVector().generate(80, random);
		bgn.generateBackgroundNoise(random, 0, 0, false, 80, buffer);
		assert.deepEqual([...buffer.subarray(0, 8)], [5, 5, 5, 5, 5, 5, 5, 5]);
		assert.ok(buffer.subarray(8).every((s) => s === 0));
	});

	it("does not learn from silence, nor from loud audio", () => {
		const bgn = new BackgroundNoise(1);
		const syncBuffer = new SyncBuffer(1, 256);
		assert.equal(bgn.update(syncBuffer), false);
		syncBuffer.pushBackInterleaved(noise(256, 20000));
		assert.equal(bgn.update(syncBuffer), false);
		assert.equal(bgn.initialized, false);
		assert.equal(bgn.energy(0), 2500);
	});

	it("learns quiet white noise and makes noise of about its level", () => {
		const bgn = new BackgroundNoise(2);
		const syncBuffer = new SyncBuffer(2, 300);
		const left = noise(256, 300, 1);
		const right = noise(256, 30, 2);
		const interleaved = new Int16Array(512);
		for (let i = 0; i < 256; i++) {
			interleaved[2 * i] = left[i] ?? 0;
			interleaved[2 * i + 1] = right[i] ?? 0;
		}
		syncBuffer.pushBackInterleaved(interleaved);
		assert.equal(bgn.update(syncBuffer), true);
		assert.equal(bgn.initialized, true);
		for (const [channel, input] of [left, right].entries()) {
			const energy = bgn.energy(channel);
			assert.ok(Math.abs(energy / meanSquare(input) - 1) < 0.1, `channel ${channel}: ${energy}`);
			assert.deepEqual([...bgn.filterState(channel)], [...input.subarray(248)]);
		}

		const random = new Int16Array(480);
		new RandomVector().generate(480, random);
		for (const channel of [0, 1]) {
			bgn.setMuteFactor(channel, 16384);
			const buffer = new Int16Array(8 + 480);
			bgn.generateBackgroundNoise(random, channel, 0, false, 480, buffer);
			const level = meanSquare(buffer.subarray(8)) / bgn.energy(channel);
			assert.ok(level > 0.5 && level < 2, `channel ${channel}: ${level}`);
			assert.deepEqual([...bgn.filterState(channel)], [...buffer.subarray(480, 488)]);
		}

		bgn.reset();
		assert.equal(bgn.initialized, false);
		assert.equal(bgn.scale(0), 20000);
		assert.equal(bgn.scaleShift(0), 24);
		assert.deepEqual([...bgn.filter(0)], [4096, 0, 0, 0, 0, 0, 0, 0, 0]);
	});

	it("copies at most eight samples of filter state", () => {
		const bgn = new BackgroundNoise(1);
		bgn.setFilterState(
			0,
			Int16Array.from({ length: 12 }, (_, i) => i + 1),
		);
		assert.deepEqual([...bgn.filterState(0)], [1, 2, 3, 4, 5, 6, 7, 8]);
		bgn.setFilterState(0, Int16Array.of(9, 9));
		assert.deepEqual([...bgn.filterState(0)], [9, 9, 3, 4, 5, 6, 7, 8]);
	});
});
