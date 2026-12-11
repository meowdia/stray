// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2021 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/reorder_optimizer_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ReorderOptimizer } from "./reorder-optimizer.ts";

describe("ReorderOptimizer", () => {
	const create = () => new ReorderOptimizer(32745, 20, 1);

	it("OnlyIncreaseDelayForReorderedPackets", () => {
		const optimizer = create();
		assert.equal(optimizer.optimalDelayMs, undefined);

		optimizer.update(60, false, 0);
		assert.equal(optimizer.optimalDelayMs, 20);
		optimizer.update(100, false, 0);
		assert.equal(optimizer.optimalDelayMs, 20);

		optimizer.update(80, true, 0);
		assert.equal(optimizer.optimalDelayMs, 100);
	});

	it("AvoidIncreasingDelayWhenProbabilityIsLow", () => {
		const optimizer = create();
		optimizer.update(40, true, 0);
		optimizer.update(40, true, 0);
		optimizer.update(40, true, 0);
		assert.equal(optimizer.optimalDelayMs, 60);

		optimizer.update(600, true, 0);
		assert.equal(optimizer.optimalDelayMs, 60);
	});

	it("BaseDelayIsSubtractedFromCost", () => {
		const optimizer = create();
		optimizer.update(40, true, 200);
		optimizer.update(40, true, 200);
		optimizer.update(40, true, 200);
		assert.equal(optimizer.optimalDelayMs, 60);

		optimizer.update(600, true, 200);
		assert.equal(optimizer.optimalDelayMs, 620);
	});
});
