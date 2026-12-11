// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/random_vector_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RandomVector } from "./random-vector.ts";

describe("RandomVector", () => {
	it("CreateAndDestroy", () => {
		new RandomVector();
	});

	it("has upstream's table", () => {
		const table = RandomVector.RANDOM_TABLE;
		assert.equal(table.length, 256);
		assert.deepEqual([...table.subarray(0, 4)], [2680, 5532, 441, 5520]);
		assert.deepEqual([...table.subarray(252)], [4761, 3205, -12259, -8579]);
		assert.equal(
			table.reduce((sum, value) => sum + value, 0),
			-168949,
		);
	});

	it("steps through its table from seed 777", () => {
		const randomVector = new RandomVector();
		const output = new Int16Array(4);
		randomVector.generate(4, output);
		const table = RandomVector.RANDOM_TABLE;
		assert.deepEqual(
			[...output],
			[778, 779, 780, 781].map((seed) => table[seed & 255]),
		);
		randomVector.reset();
		const again = new Int16Array(4);
		randomVector.generate(4, again);
		assert.deepEqual(again, output);
	});

	it("keeps the seed increment within the table", () => {
		const randomVector = new RandomVector();
		assert.equal(randomVector.seedIncrement, 1);
		randomVector.increaseSeedIncrement(300);
		assert.equal(randomVector.seedIncrement, 301 & 255);
		randomVector.increaseSeedIncrement(-100);
		assert.equal(randomVector.seedIncrement, (45 - 100) & 255);
		randomVector.reset();
		randomVector.seedIncrement = -1;
		const output = new Int16Array(2);
		randomVector.generate(2, output);
		assert.deepEqual([...output], [RandomVector.RANDOM_TABLE[776 & 255], RandomVector.RANDOM_TABLE[775 & 255]]);
	});
});
