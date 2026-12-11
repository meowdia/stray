// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/delay_manager_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DelayManager } from "./delay-manager.ts";
import { TickTimer } from "./tick-timer.ts";

describe("DelayManager", () => {
	it("UpdateNormal", () => {
		const timer = new TickTimer();
		const manager = new DelayManager(timer);
		for (let i = 0; i < 50; i++) {
			manager.update(0, false);
			timer.increment(2);
		}
		assert.equal(manager.targetDelayMs, 20);
	});

	it("starts at 80 ms", () => {
		assert.equal(new DelayManager(new TickTimer()).targetDelayMs, 80);
	});
});
