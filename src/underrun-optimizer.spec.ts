// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2021 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/underrun_optimizer_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UnderrunOptimizer } from "./underrun-optimizer.ts";
import { TickTimer } from "./tick-timer.ts";

describe("UnderrunOptimizer", () => {
	it("ResamplePacketDelays", () => {
		const timer = new TickTimer();
		const quantile = Math.round(0.95 * 2 ** 30);
		const forgetFactor = Math.trunc(0.9993 * 2 ** 15);
		const optimizer = new UnderrunOptimizer(timer, quantile, forgetFactor, undefined, 500);
		for (let i = 0; i < 500; i += 20) {
			optimizer.update(i);
			assert.equal(optimizer.optimalDelayMs, undefined);
		}
		timer.increment(500 / 10 + 1);
		optimizer.update(0);
		assert.equal(optimizer.optimalDelayMs, 500);
	});
});
