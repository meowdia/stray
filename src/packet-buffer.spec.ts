// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/packet_buffer_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EncodedAudioFrame } from "./audio-decoder.ts";
import { Packet, priorityGreaterThanOrEqual, priorityLessThanOrEqual } from "./packet.ts";
import { PacketBuffer, type PacketBufferStatistics } from "./packet-buffer.ts";
import { TickTimer } from "./tick-timer.ts";

class StatsRecorder implements PacketBufferStatistics {
	readonly calls: string[] = [];

	packetsDiscarded(numPackets: number) {
		this.calls.push(`PacketsDiscarded(${numPackets})`);
	}

	secondaryPacketsDiscarded(numPackets: number) {
		this.calls.push(`SecondaryPacketsDiscarded(${numPackets})`);
	}

	flushedPacketBuffer() {
		this.calls.push("FlushedPacketBuffer");
	}

	take() {
		return this.calls.splice(0);
	}
}

const times = (n: number, call: string) => new Array<string>(n).fill(call);

const frame = (duration: number, isDtxPacket = false): EncodedAudioFrame => ({
	duration,
	isDtxPacket,
	decode: () => undefined,
});

class PacketGenerator {
	seqNo = 0;
	ts = 0;
	pt = 0;
	frameSize = 0;

	constructor(seqNo: number, ts: number, pt: number, frameSize: number) {
		this.reset(seqNo, ts, pt, frameSize);
	}

	reset(seqNo: number, ts: number, pt: number, frameSize: number) {
		this.seqNo = seqNo;
		this.ts = ts;
		this.pt = pt;
		this.frameSize = frameSize;
	}

	nextPacket(payloadSizeBytes: number, audioFrame?: EncodedAudioFrame) {
		const packet = new Packet();
		packet.sequenceNumber = this.seqNo;
		packet.timestamp = this.ts;
		packet.payloadType = this.pt;
		packet.payload = new Uint8Array(payloadSizeBytes);
		this.seqNo = (this.seqNo + 1) & 0xffff;
		this.ts = (this.ts + this.frameSize) >>> 0;
		packet.frame = audioFrame;
		return packet;
	}
}

const SMART_FLUSHING = { targetLevelThresholdMs: 0, targetLevelMultiplier: 2 };

describe("PacketBuffer", () => {
	it("CreateAndDestroy", () => {
		const buffer = new PacketBuffer(10, new TickTimer(), new StatsRecorder());
		assert.equal(buffer.empty, true);
	});

	it("InsertPacket", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(10, new TickTimer(), stats);
		const gen = new PacketGenerator(17, 4711, 0, 10);
		const packet = gen.nextPacket(100);
		assert.equal(buffer.insertPacket(packet.clone(), 10, 8000, 60), 0);
		assert.deepEqual(buffer.nextTimestamp(), { returnCode: PacketBuffer.OK, nextTimestamp: 4711 });
		assert.equal(buffer.empty, false);
		assert.equal(buffer.numPacketsInBuffer, 1);
		assert.ok(buffer.peekNextPacket()?.equals(packet));
		assert.deepEqual(stats.take(), []);
	});

	it("FlushBuffer", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(10, new TickTimer(), stats);
		const gen = new PacketGenerator(0, 0, 0, 10);
		for (let i = 0; i < 10; i++) {
			assert.equal(buffer.insertPacket(gen.nextPacket(10), 10, 8000, 60), PacketBuffer.OK);
		}
		assert.equal(buffer.numPacketsInBuffer, 10);
		assert.equal(buffer.empty, false);
		assert.deepEqual(stats.take(), []);

		buffer.flush();
		assert.deepEqual(stats.take(), [...times(10, "PacketsDiscarded(1)"), "FlushedPacketBuffer"]);
		assert.equal(buffer.numPacketsInBuffer, 0);
		assert.equal(buffer.empty, true);
	});

	it("OverfillBuffer", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(10, new TickTimer(), stats);
		const gen = new PacketGenerator(0, 0, 0, 10);
		for (let i = 0; i < 10; i++) {
			assert.equal(buffer.insertPacket(gen.nextPacket(10), 10, 8000, 60), PacketBuffer.OK);
		}
		assert.equal(buffer.numPacketsInBuffer, 10);
		assert.equal(buffer.nextTimestamp().nextTimestamp, 0);

		const packet = gen.nextPacket(10);
		assert.equal(buffer.insertPacket(packet.clone(), 10, 8000, 60), PacketBuffer.FLUSHED);
		assert.deepEqual(stats.take(), [...times(10, "PacketsDiscarded(1)"), "FlushedPacketBuffer"]);
		assert.equal(buffer.numPacketsInBuffer, 1);
		assert.deepEqual(buffer.nextTimestamp(), { returnCode: PacketBuffer.OK, nextTimestamp: packet.timestamp });
	});

	it("ExtractOrderRedundancy", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(100, new TickTimer(), stats);
		const frameSize = 10;
		const packetFacts: [
			sequence: number,
			timestamp: number,
			payloadType: number,
			primary: boolean,
			extractionIndex: number,
		][] = [
			[0xfffd, 0xffffffd7, 0, true, 0],
			[0xfffe, 0xffffffe1, 0, true, 1],
			[0xfffe, 0xffffffd7, 1, false, -1],
			[0xffff, 0xffffffeb, 0, true, 2],
			[0xffff, 0xffffffe1, 1, false, -1],
			[0x0000, 0xfffffff5, 0, true, 3],
			[0x0000, 0xffffffeb, 1, false, -1],
			[0x0001, 0xffffffff, 0, true, 4],
			[0x0001, 0xfffffff5, 1, false, -1],
			[0x0002, 0x0000000a, 0, true, 5],
			[0x0002, 0xffffffff, 1, false, -1],
			[0x0003, 0x0000000a, 1, false, -1],
			[0x0004, 0x0000001e, 0, true, 7],
			[0x0004, 0x00000014, 1, false, 6],
			[0x0005, 0x0000001e, 0, true, -1],
			[0x0005, 0x00000014, 1, false, -1],
			[0x0006, 0x00000028, 0, true, 8],
			[0x0006, 0x0000001e, 1, false, -1],
		];
		const expectPacketsInBuffer = 9;
		const expectOrder: Packet[] = [];
		const gen = new PacketGenerator(0, 0, 0, frameSize);
		for (const [sequenceNumber, timestamp, payloadType, primary, extractOrder] of packetFacts) {
			gen.reset(sequenceNumber, timestamp, payloadType, frameSize);
			const packet = gen.nextPacket(10);
			packet.priority.codecLevel = primary ? 0 : 1;
			assert.equal(buffer.insertPacket(packet.clone(), frameSize, 8000, 60), PacketBuffer.OK);
			const expected = extractOrder >= 0 ? [] : [primary ? "PacketsDiscarded(1)" : "SecondaryPacketsDiscarded(1)"];
			assert.deepEqual(stats.take(), expected);
			if (extractOrder >= 0) {
				expectOrder[extractOrder] = packet;
			}
		}
		assert.equal(buffer.numPacketsInBuffer, expectPacketsInBuffer);
		for (const expected of expectOrder) {
			assert.ok(buffer.getNextPacket()?.equals(expected));
		}
		assert.equal(buffer.empty, true);
	});

	it("DiscardPackets", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(100, new TickTimer(), stats);
		const startTs = 4711;
		const tsIncrement = 10;
		const gen = new PacketGenerator(17, startTs, 0, tsIncrement);
		const totalPackets = 10;
		for (let i = 0; i < totalPackets; i++) {
			buffer.insertPacket(gen.nextPacket(10), tsIncrement, 8000, 60);
		}
		assert.equal(buffer.numPacketsInBuffer, 10);

		let currentTs = startTs;
		const discardPackets = 5;
		for (let i = 0; i < discardPackets; i++) {
			assert.deepEqual(buffer.nextTimestamp(), { returnCode: PacketBuffer.OK, nextTimestamp: currentTs });
			assert.equal(buffer.discardNextPacket(), PacketBuffer.OK);
			assert.deepEqual(stats.take(), ["PacketsDiscarded(1)"]);
			currentTs += tsIncrement;
		}

		const remainingPackets = totalPackets - discardPackets;
		const skipPackets = 1;
		buffer.discardOldPackets(startTs + totalPackets * tsIncrement, remainingPackets * tsIncrement);
		assert.deepEqual(stats.take(), times(remainingPackets - skipPackets, "PacketsDiscarded(1)"));
		assert.equal(buffer.numPacketsInBuffer, skipPackets);
		assert.deepEqual(buffer.nextTimestamp(), { returnCode: PacketBuffer.OK, nextTimestamp: currentTs });

		buffer.discardAllOldPackets(startTs + totalPackets * tsIncrement);
		assert.deepEqual(stats.take(), times(skipPackets, "PacketsDiscarded(1)"));
		assert.equal(buffer.empty, true);
	});

	it("Reordering", () => {
		const buffer = new PacketBuffer(100, new TickTimer(), new StatsRecorder());
		const startTs = 4711;
		const tsIncrement = 10;
		const gen = new PacketGenerator(17, startTs, 0, tsIncrement);
		const list: Packet[] = [];
		for (let i = 0; i < 10; i++) {
			const packet = gen.nextPacket(10);
			if (i % 2) {
				list.unshift(packet);
			} else {
				list.push(packet);
			}
		}
		for (const packet of list) {
			assert.equal(buffer.insertPacket(packet, 10, 8000, 60), PacketBuffer.OK);
		}
		assert.equal(buffer.numPacketsInBuffer, 10);
		let currentTs = startTs;
		for (let i = 0; i < 10; i++) {
			assert.equal(buffer.getNextPacket()?.timestamp, currentTs);
			currentTs += tsIncrement;
		}
		assert.equal(buffer.empty, true);
	});

	it("Failures", () => {
		const gen = new PacketGenerator(17, 4711, 0, 10);
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(100, new TickTimer(), stats);
		const packet = gen.nextPacket(100);
		packet.payload = new Uint8Array(0);
		assert.equal(buffer.insertPacket(packet, 10, 8000, 60), PacketBuffer.INVALID_PACKET);
		assert.deepEqual(buffer.nextTimestamp(), { returnCode: PacketBuffer.BUFFER_EMPTY });
		assert.deepEqual(buffer.nextHigherTimestamp(0), { returnCode: PacketBuffer.BUFFER_EMPTY });
		assert.equal(buffer.peekNextPacket(), undefined);
		assert.equal(buffer.getNextPacket(), undefined);
		assert.equal(buffer.discardNextPacket(), PacketBuffer.BUFFER_EMPTY);
		buffer.discardAllOldPackets(0);
		assert.deepEqual(stats.take(), []);
	});

	it("ComparePackets", () => {
		const gen = new PacketGenerator(0, 0, 0, 10);
		const check = (x: Packet, y: Packet, order: number) => {
			assert.equal(x.equals(y), order === 0);
			assert.equal(x.notEquals(y), order !== 0);
			assert.equal(x.lessThan(y), order < 0);
			assert.equal(x.greaterThan(y), order > 0);
			assert.equal(x.lessThanOrEqual(y), order <= 0);
			assert.equal(x.greaterThanOrEqual(y), order >= 0);
		};
		const a = gen.nextPacket(10);
		const b = gen.nextPacket(10);
		check(a, b, -1);

		a.timestamp = 0xffffffff - 10;
		check(a, b, -1);

		check(a, a, 0);

		a.timestamp = b.timestamp;
		check(a, b, -1);

		a.sequenceNumber = 0xffff;
		check(a, b, -1);

		a.sequenceNumber = b.sequenceNumber;
		a.priority = { codecLevel: 1, redLevel: 0 };
		b.priority = { codecLevel: 0, redLevel: 0 };
		check(a, b, 1);

		const c = gen.nextPacket(0);
		const d = gen.nextPacket(0);
		c.timestamp = b.timestamp;
		d.timestamp = b.timestamp;
		c.sequenceNumber = b.sequenceNumber;
		d.sequenceNumber = b.sequenceNumber;
		c.priority = { codecLevel: 1, redLevel: 1 };
		d.priority = { codecLevel: 0, redLevel: 1 };
		check(c, d, 1);
		check(c, a, 1);
		check(c, b, 1);
		check(a, d, 1);
		check(d, b, 1);
	});

	it("GetSpanSamples", () => {
		const frameSizeSamples = 10;
		const startTimestamp = 0xfffffffe;
		const sampleRateHz = 48000;
		const buffer = new PacketBuffer(3, new TickTimer(), new StatsRecorder());
		const gen = new PacketGenerator(0, startTimestamp, 0, frameSizeSamples);
		const packet1 = gen.nextPacket(1);
		const packet2 = gen.nextPacket(1, frame(frameSizeSamples));
		assert.ok(packet1.timestamp > packet2.timestamp);

		assert.equal(buffer.insertPacket(packet1, frameSizeSamples, sampleRateHz, 60), PacketBuffer.OK);
		const lastDecodedSizeSamples = 2;
		assert.equal(buffer.getSpanSamples(lastDecodedSizeSamples, sampleRateHz, false), lastDecodedSizeSamples);

		assert.equal(buffer.insertPacket(packet2, frameSizeSamples, sampleRateHz, 60), PacketBuffer.OK);
		assert.equal(buffer.getSpanSamples(0, sampleRateHz, false), frameSizeSamples * 2);
		assert.equal(buffer.getSpanSamples(lastDecodedSizeSamples, sampleRateHz, false), frameSizeSamples * 2);
	});

	for (const rate of [44100, 48000]) {
		it(`counts packet waiting time in samples at ${rate} Hz`, () => {
			const tickTimer = new TickTimer();
			const buffer = new PacketBuffer(3, tickTimer, new StatsRecorder());
			const gen = new PacketGenerator(0, 0xfffffffe, 0, 10);
			assert.equal(buffer.insertPacket(gen.nextPacket(1), 10, rate, 60), PacketBuffer.OK);
			assert.equal(buffer.getSpanSamples(0, rate, true), 0);
			tickTimer.increment();
			assert.equal(buffer.getSpanSamples(0, rate, true), rate / 100);
			tickTimer.increment();
			assert.equal(buffer.getSpanSamples(0, rate, true), rate / 50);
		});
	}

	it("PartialFlush", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(10, new TickTimer(), stats, SMART_FLUSHING);
		const gen = new PacketGenerator(0, 0, 0, 10);
		for (let i = 0; i < 10; i++) {
			assert.equal(buffer.insertPacket(gen.nextPacket(10), 10, 1000, 100), PacketBuffer.OK);
		}
		assert.equal(buffer.numPacketsInBuffer, 10);
		assert.equal(buffer.empty, false);

		buffer.partialFlush(30, 1000, 10);
		assert.deepEqual(stats.take(), times(7, "PacketsDiscarded(1)"));
		assert.equal(buffer.numPacketsInBuffer, 3);
		assert.equal(buffer.empty, false);
	});

	it("SmartFlushOverfillBuffer", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(10, new TickTimer(), stats, SMART_FLUSHING);
		const gen = new PacketGenerator(0, 0, 0, 10);
		for (let i = 0; i < 10; i++) {
			assert.equal(buffer.insertPacket(gen.nextPacket(10), 10, 1000, 100), PacketBuffer.OK);
		}
		assert.equal(buffer.numPacketsInBuffer, 10);
		assert.equal(buffer.nextTimestamp().nextTimestamp, 0);

		const packet = gen.nextPacket(10);
		assert.equal(buffer.insertPacket(packet.clone(), 10, 1000, 40), PacketBuffer.PARTIAL_FLUSH);
		assert.deepEqual(stats.take(), times(6, "PacketsDiscarded(1)"));
		assert.equal(buffer.numPacketsInBuffer, 5);
	});

	it("IsObsoleteTimestamp", () => {
		const testIsObsoleteTimestamp = (limit: number) => {
			const obsolete = (ts: number, lim: number, horizon: number) =>
				PacketBuffer.isObsoleteTimestamp(ts >>> 0, lim >>> 0, horizon);
			// A zero horizon means half the timestamp range.
			const zeroHorizon = 0;
			const k2Pow31Minus1 = 0x7fffffff;
			assert.equal(obsolete(limit, limit, zeroHorizon), false);
			assert.equal(obsolete(limit - 1, limit, zeroHorizon), true);
			assert.equal(obsolete(limit - k2Pow31Minus1, limit, zeroHorizon), true);
			assert.equal(obsolete(limit + 1, limit, zeroHorizon), false);
			// At exactly half the timestamp range, the smaller raw value is considered older.
			const other = (limit + 2 ** 31) >>> 0;
			const lowest = Math.min(limit, other);
			const highest = Math.max(limit, other);
			assert.equal(obsolete(lowest, highest, zeroHorizon), true);
			assert.equal(obsolete(highest, lowest, zeroHorizon), false);

			const horizon = 10;
			assert.equal(obsolete(limit, limit, horizon), false);
			assert.equal(obsolete(limit - 1, limit, horizon), true);
			assert.equal(obsolete(limit - 9, limit, horizon), true);
			assert.equal(obsolete(limit - 10, limit, horizon), false);
			assert.equal(obsolete(limit - k2Pow31Minus1, limit, horizon), false);
			assert.equal(obsolete(limit + 1, limit, horizon), false);
			assert.equal(obsolete(limit + 2 ** 31, limit, horizon), false);
		};
		testIsObsoleteTimestamp(0);
		testIsObsoleteTimestamp(1);
		testIsObsoleteTimestamp(0xffffffff);
		testIsObsoleteTimestamp(0x80000000);
		testIsObsoleteTimestamp(0x80000001);
		testIsObsoleteTimestamp(0x7fffffff);
	});

	it("fills smart flushing options left out with the defaults", () => {
		const stats = new StatsRecorder();
		const buffer = new PacketBuffer(200, new TickTimer(), stats, { targetLevelMultiplier: 2 });
		const gen = new PacketGenerator(0, 0, 0, 480);
		for (let i = 0; i < 120; i++) {
			assert.equal(buffer.insertPacket(gen.nextPacket(10), 480, 48000, 100), PacketBuffer.OK);
		}
		assert.equal(buffer.insertPacket(gen.nextPacket(10), 480, 48000, 100), PacketBuffer.PARTIAL_FLUSH);
		assert.equal(buffer.numPacketsInBuffer, 61);
		assert.deepEqual(stats.take(), times(60, "PacketsDiscarded(1)"));
	});

	it("orders inclusive codec priorities from low to high", () => {
		const high = { codecLevel: 0, redLevel: 0 };
		const low = { codecLevel: 1, redLevel: 0 };
		assert.equal(priorityLessThanOrEqual(high, low), false);
		assert.equal(priorityLessThanOrEqual(low, high), true);
		assert.equal(priorityGreaterThanOrEqual(high, low), true);
		assert.equal(priorityGreaterThanOrEqual(low, high), false);
	});
});
