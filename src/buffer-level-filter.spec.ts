// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/buffer_level_filter_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BufferLevelFilter } from "./buffer-level-filter.ts";

describe("BufferLevelFilter", () => {
	it("CreateAndDestroy", () => {
		assert.equal(new BufferLevelFilter().filteredCurrentLevel, 0);
	});

	it("ConvergenceTest", () => {
		const filter = new BufferLevelFilter();
		for (let times = 10; times <= 50; times += 10) {
			for (let value = 100; value <= 200; value += 10) {
				filter.reset();
				filter.setTargetBufferLevel(20);
				for (let i = 0; i < times; i++) {
					filter.update(value, 0);
				}
				const expected = Math.trunc((1 - (251 / 256) ** times) * value);
				assert.ok(Math.abs(filter.filteredCurrentLevel - expected) <= 1, `times = ${times}, value = ${value}`);
			}
		}
	});

	it("FilterFactor", () => {
		const filter = new BufferLevelFilter();
		const fill = () => {
			for (let i = 0; i < 10; i++) {
				filter.update(100, 0);
			}
		};
		filter.setTargetBufferLevel(60);
		fill();
		assert.equal(filter.filteredCurrentLevel, 15);

		filter.reset();
		filter.setTargetBufferLevel(140);
		fill();
		assert.equal(filter.filteredCurrentLevel, 11);

		filter.reset();
		filter.setTargetBufferLevel(160);
		fill();
		assert.equal(filter.filteredCurrentLevel, 8);
	});

	it("TimeStretchedSamples", () => {
		const filter = new BufferLevelFilter();
		filter.setTargetBufferLevel(20);
		for (let i = 0; i < 10; i++) {
			filter.update(100, 0);
		}
		assert.equal(filter.filteredCurrentLevel, 18);
		filter.update(filter.filteredCurrentLevel, 3);
		assert.equal(filter.filteredCurrentLevel, 18 - 3);
		filter.update(filter.filteredCurrentLevel, -3);
		assert.equal(filter.filteredCurrentLevel, 18);
	});

	it("never goes below zero, and holds at most what 32 bits hold in Q8", () => {
		const filter = new BufferLevelFilter();
		filter.update(10, 1000);
		assert.equal(filter.filteredCurrentLevel, 0);
		filter.update(2 ** 40, 0);
		assert.equal(filter.filteredCurrentLevel, 2 ** 23);
		filter.setFilteredBufferLevel(2 ** 30);
		assert.equal(filter.filteredCurrentLevel, 2 ** 23);
	});

	it("interprets the flushed level as a signed 32-bit sample count", () => {
		const filter = new BufferLevelFilter();
		filter.setFilteredBufferLevel(2 ** 32 - 5);
		assert.equal(filter.filteredCurrentLevel, -5);
		filter.update(3, 0);
		assert.equal(filter.filteredCurrentLevel, 0);
	});
});
