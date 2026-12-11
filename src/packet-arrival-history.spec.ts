// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2022 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/packet_arrival_history_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PacketArrivalHistory } from "./packet-arrival-history.ts";
import { TickTimer } from "./tick-timer.ts";

describe("PacketArrivalHistory", () => {
	const FS_KHZ = 8;
	const FRAME_MS = 20;
	const FRAME_SAMPLES = FRAME_MS * FS_KHZ;
	const WINDOW_MS = 1000;

	function setup(start = 0x12345678) {
		const timer = new TickTimer();
		const history = new PacketArrivalHistory(timer, WINDOW_MS);
		history.sampleRate = 8000;
		let timestamp = start;
		return {
			timer,
			history,
			get timestamp() {
				return timestamp;
			},
			incrementTime: (ms: number) => timer.increment(ms / 10),
			insertPacketAndGetDelay(deltaMs: number) {
				const at = (timestamp + deltaMs * FS_KHZ) >>> 0;
				if (deltaMs > 0) {
					timestamp = at;
				}
				assert.ok(history.insert(at, FRAME_SAMPLES));
				assert.equal(history.isNewestRtpTimestamp(at), deltaMs >= 0);
				return history.getDelayMs(at);
			},
		};
	}

	it("RelativeArrivalDelay", () => {
		const t = setup();
		assert.equal(t.insertPacketAndGetDelay(0), 0);

		t.incrementTime(FRAME_MS);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 0);

		t.incrementTime(2 * FRAME_MS);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 20);

		assert.equal(t.insertPacketAndGetDelay(-3 * FRAME_MS), 80);

		t.incrementTime(2 * FRAME_MS);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 40);

		assert.equal(t.insertPacketAndGetDelay(4 * FRAME_MS), 0);

		t.incrementTime(2 * FRAME_MS);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 20);

		assert.equal(t.history.getMaxDelayMs(), 80);
	});

	it("measures late arrivals against a 44.1 kHz sender clock", () => {
		const timer = new TickTimer();
		const history = new PacketArrivalHistory(timer, 20_000);
		history.sampleRate = 44100;
		history.insert(0, 441);
		timer.increment(1003);
		history.insert(441_000, 441);
		assert.equal(history.getDelayMs(441_000), 30);
	});

	it("ReorderedPackets", () => {
		const t = setup();
		assert.equal(t.insertPacketAndGetDelay(0), 0);
		assert.equal(t.insertPacketAndGetDelay(-80), 80);
		assert.equal(t.insertPacketAndGetDelay(-FRAME_MS), 20);

		t.incrementTime(4 * FRAME_MS);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 60);
		assert.equal(t.history.getMaxDelayMs(), 60);
	});

	it("MaxHistorySize", () => {
		const t = setup();
		assert.equal(t.insertPacketAndGetDelay(0), 0);

		t.incrementTime(2 * FRAME_MS);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 20);
		assert.equal(t.history.getMaxDelayMs(), 20);

		t.incrementTime(WINDOW_MS + FRAME_MS);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS + WINDOW_MS), 0);
		assert.equal(t.history.getMaxDelayMs(), 0);
	});

	for (const [name, start] of [
		["TimestampWraparound", 2 ** 32 - 1],
		["TimestampWraparoundBackwards", 0],
	] as const) {
		it(name, () => {
			const t = setup(start);
			assert.equal(t.insertPacketAndGetDelay(0), 0);

			t.incrementTime(2 * FRAME_MS);
			assert.equal(t.insertPacketAndGetDelay(FRAME_MS), FRAME_MS);

			assert.equal(t.insertPacketAndGetDelay(-2 * FRAME_MS), 3 * FRAME_MS);

			assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 0);

			assert.equal(t.history.getMaxDelayMs(), FRAME_MS);
		});
	}

	it("OldPacketShouldNotBeInserted", () => {
		const t = setup();
		assert.equal(t.insertPacketAndGetDelay(0), 0);
		assert.equal(t.history.insert((t.timestamp - WINDOW_MS * FS_KHZ - 1) >>> 0, FRAME_SAMPLES), false);
	});

	it("DuplicatePacketShouldNotBeInserted", () => {
		const t = setup();
		const first = t.timestamp;
		assert.equal(t.insertPacketAndGetDelay(0), 0);
		assert.equal(t.insertPacketAndGetDelay(FRAME_MS), 0);
		assert.equal(t.history.insert(first, FRAME_SAMPLES), false);
	});

	it("keeps the first packet when another comes with the same timestamp and more audio", () => {
		const t = setup();
		assert.equal(t.insertPacketAndGetDelay(0), 0);
		assert.equal(t.history.insert(t.timestamp, 2 * FRAME_SAMPLES), true);
		assert.equal(t.history.size, 1);
	});

	it("OverlappingPacketShouldNotBeInserted", () => {
		const t = setup();
		assert.equal(t.insertPacketAndGetDelay(0), 0);
		assert.equal(t.history.insert(t.timestamp + FRAME_SAMPLES / 2, FRAME_SAMPLES / 2), false);
	});
});
