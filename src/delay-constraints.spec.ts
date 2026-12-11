// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2024 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/delay_constraints_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DelayConstraints } from "./delay-constraints.ts";

describe("DelayConstraints", () => {
	const MAX_PACKETS = 200;
	const FRAME_MS = 20;
	const MAX_BUFFER_MS = MAX_PACKETS * FRAME_MS;
	const create = () => new DelayConstraints(MAX_PACKETS, 0);

	it("NoConstraints", () => {
		const constraints = create();
		assert.equal(constraints.clamp(100), 100);
		assert.equal(constraints.clamp(0), 0);
	});

	it("MaxDelay", () => {
		const constraints = create();
		assert.ok(constraints.setMaximumDelay(60));
		assert.equal(constraints.clamp(100), 60);
	});

	it("MinDelay", () => {
		const constraints = create();
		constraints.setMinimumDelay(7 * FRAME_MS);
		assert.equal(constraints.clamp(20), 7 * FRAME_MS);
	});

	it("BaseMinimumDelayCheckValidRange", () => {
		const constraints = create();
		assert.equal(constraints.setBaseMinimumDelay(-1), false);
		assert.equal(constraints.setBaseMinimumDelay(10001), false);
		assert.equal(constraints.baseMinimumDelay, 0);
		assert.ok(constraints.setBaseMinimumDelay(7999));
		assert.equal(constraints.baseMinimumDelay, 7999);
	});

	it("BaseMinimumDelayLowerThanMinimumDelay", () => {
		const constraints = create();
		assert.ok(constraints.setBaseMinimumDelay(100));
		assert.ok(constraints.setMinimumDelay(200));
		assert.equal(constraints.effectiveMinimumDelay, 200);
	});

	it("BaseMinimumDelayGreaterThanMinimumDelay", () => {
		const constraints = create();
		assert.ok(constraints.setBaseMinimumDelay(70));
		assert.ok(constraints.setMinimumDelay(30));
		assert.equal(constraints.effectiveMinimumDelay, 70);
	});

	it("BaseMinimumDelayGreaterThanBufferSize", () => {
		const constraints = create();
		assert.ok(constraints.setPacketAudioLength(FRAME_MS));
		assert.ok(constraints.setMaximumDelay(20));
		assert.ok(constraints.setMinimumDelay(12));
		assert.ok(constraints.setBaseMinimumDelay(MAX_BUFFER_MS + 1));
		assert.ok(constraints.setMaximumDelay(0));
		assert.equal(constraints.effectiveMinimumDelay, (3 * MAX_BUFFER_MS) / 4);
	});

	it("BaseMinimumDelayGreaterThanMaximumDelay", () => {
		const constraints = create();
		assert.ok(constraints.setMaximumDelay(400));
		assert.ok(constraints.setMinimumDelay(20));
		assert.ok(constraints.setBaseMinimumDelay(401));
		assert.equal(constraints.effectiveMinimumDelay, 400);
	});

	it("BaseMinimumDelayLowerThanMaxSize", () => {
		const constraints = create();
		assert.ok(constraints.setMaximumDelay(400));
		assert.ok(constraints.setMinimumDelay(20));
		assert.ok(constraints.setBaseMinimumDelay(399));
		assert.equal(constraints.effectiveMinimumDelay, 399);
	});

	it("MinimumDelayMemorization", () => {
		const constraints = create();
		assert.ok(constraints.setBaseMinimumDelay(10));
		assert.ok(constraints.setMinimumDelay(20));
		assert.equal(constraints.effectiveMinimumDelay, 20);
		assert.ok(constraints.setBaseMinimumDelay(30));
		assert.equal(constraints.effectiveMinimumDelay, 30);
		assert.ok(constraints.setBaseMinimumDelay(10));
		assert.equal(constraints.effectiveMinimumDelay, 20);
	});

	it("BaseMinimumDelay", () => {
		const constraints = create();
		assert.ok(constraints.setBaseMinimumDelay(7 * FRAME_MS));
		assert.equal(constraints.baseMinimumDelay, 7 * FRAME_MS);
		assert.equal(constraints.clamp(20), 7 * FRAME_MS);
	});

	it("Failures", () => {
		const constraints = create();
		assert.equal(constraints.setPacketAudioLength(0), false);
		assert.equal(constraints.setPacketAudioLength(-1), false);

		assert.ok(constraints.setMaximumDelay(20));
		assert.equal(constraints.setMinimumDelay(40), false);

		assert.ok(constraints.setMaximumDelay(100));
		assert.ok(constraints.setMinimumDelay(80));
		assert.equal(constraints.setMaximumDelay(60), false);
	});
});
