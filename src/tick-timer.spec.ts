// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2016 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc api/neteq/tick_timer_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TickTimer } from "./tick-timer.ts";

describe("TickTimer", () => {
	it("DefaultMsPerTick", () => {
		assert.equal(new TickTimer().msPerTick, 10);
	});

	it("CustomMsPerTick", () => {
		assert.equal(new TickTimer(17).msPerTick, 17);
	});

	it("Increment", () => {
		const tt = new TickTimer();
		assert.equal(tt.ticks, 0);
		tt.increment();
		assert.equal(tt.ticks, 1);
		for (let i = 0; i < 17; i++) {
			tt.increment();
		}
		assert.equal(tt.ticks, 18);
		tt.increment(17);
		assert.equal(tt.ticks, 35);
	});

	it("Stopwatch", () => {
		const tt = new TickTimer();
		tt.increment(17);
		const sw = tt.getNewStopwatch();
		assert.equal(sw.elapsedTicks, 0);
		assert.equal(sw.elapsedMs, 0);
		tt.increment();
		assert.equal(sw.elapsedTicks, 1);
		assert.equal(sw.elapsedMs, 10);
	});

	it("StopwatchWithCustomTicktime", () => {
		const tt = new TickTimer(17);
		const sw = tt.getNewStopwatch();
		assert.equal(sw.elapsedMs, 0);
		tt.increment();
		assert.equal(sw.elapsedMs, 17);
	});

	it("Countdown", () => {
		const tt = new TickTimer();
		tt.increment(4711);
		const cd = tt.getNewCountdown(17);
		assert.equal(cd.finished, false);
		tt.increment();
		assert.equal(cd.finished, false);
		tt.increment(16);
		assert.equal(cd.finished, true);
		tt.increment();
		assert.equal(cd.finished, true);
		tt.increment(1234);
		assert.equal(cd.finished, true);
	});

	it("serves as a clock in ms", () => {
		const tt = new TickTimer(20);
		tt.increment(3);
		assert.equal(tt.now(), 60);
		assert.throws(() => new TickTimer(0), RangeError);
	});
});
