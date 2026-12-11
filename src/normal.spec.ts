// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/normal_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AudioMultiVector } from "./audio-multi-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import { Expand } from "./expand.ts";
import { Normal } from "./normal.ts";
import { RandomVector } from "./random-vector.ts";
import { StatisticsCalculator } from "./statistics-calculator.ts";
import { SyncBuffer } from "./sync-buffer.ts";
import { TickTimer } from "./tick-timer.ts";

class MockExpand extends Expand {
	calls: string[] = [];
	processOutput: AudioMultiVector | undefined;

	override reset() {
		this.calls.push("Reset");
	}

	override process(output: AudioMultiVector) {
		this.calls.push("Process");
		this.processOutput?.copyTo(output);
		return 0;
	}

	override setParametersForNormalAfterExpand() {
		this.calls.push("SetParametersForNormalAfterExpand");
	}

	override setParametersForMergeAfterExpand() {
		this.calls.push("SetParametersForMergeAfterExpand");
	}
}

function setUp(fs: number, channels: number, syncBufferLength = 1000) {
	const bgn = new BackgroundNoise(channels);
	const syncBuffer = new SyncBuffer(channels, syncBufferLength);
	const randomVector = new RandomVector();
	const statistics = new StatisticsCalculator(new TickTimer());
	const expand = new MockExpand(bgn, syncBuffer, randomVector, statistics, fs, channels);
	const normal = new Normal(fs, bgn, expand, statistics);
	return { bgn, syncBuffer, statistics, expand, normal };
}

describe("Normal", () => {
	it("CreateAndDestroy", () => {
		const fs = 8000;
		const channels = 1;
		const bgn = new BackgroundNoise(channels);
		const syncBuffer = new SyncBuffer(1, 1000);
		const randomVector = new RandomVector();
		const statistics = new StatisticsCalculator(new TickTimer());
		const expand = new Expand(bgn, syncBuffer, randomVector, statistics, fs, channels);
		new Normal(fs, bgn, expand, statistics);
	});

	it("AvoidDivideByZero", () => {
		const channels = 1;
		const { expand, normal } = setUp(8000, channels);
		const input = new Int16Array(1000);
		const output = new AudioMultiVector(channels);

		assert.equal(normal.process(input, 0, "expand", output), 0);
		assert.equal(output.size, 0);
		assert.deepEqual(expand.calls, []);

		// With 63 silent samples, the energy length rounds to zero after scaling.
		const inputSizeSamples = 63;
		assert.equal(normal.process(input, inputSizeSamples, "expand", output), inputSizeSamples);
		assert.deepEqual(expand.calls, ["SetParametersForNormalAfterExpand", "Process", "Reset"]);
	});

	it("InputLengthAndChannelsDoNotMatch", () => {
		const channels = 2;
		const { expand, normal } = setUp(8000, channels);
		const input = new Int16Array(1000);
		const output = new AudioMultiVector(channels);

		const inputLen = 80 * channels - 1;
		assert.equal(normal.process(input, inputLen, "expand", output), 0);
		assert.equal(output.size, 0);
		assert.deepEqual(expand.calls, []);
	});

	it("LastModeExpand120msPacket", () => {
		const fs = 48000;
		const packetsizeBytes = 11520;
		const channels = 1;
		const { expand, normal } = setUp(fs, channels);
		const input = new Int16Array(packetsizeBytes);
		const output = new AudioMultiVector(channels);

		expand.processOutput = new AudioMultiVector(1, 11520);
		assert.equal(normal.process(input, packetsizeBytes, "expand", output), packetsizeBytes);
		assert.equal(output.size, packetsizeBytes);
		assert.deepEqual(expand.calls, ["SetParametersForNormalAfterExpand", "Process", "Reset"]);
	});

	it("plays a short frame after comfort noise without ending a concealment event", (t) => {
		const channels = 1;
		const inputFrames = 10;
		const { expand, normal, statistics } = setUp(48000, channels);
		const endExpandEvent = t.mock.method(statistics, "endExpandEvent");
		const output = new AudioMultiVector(channels);
		const input = new Int16Array(channels * inputFrames);
		assert.equal(normal.process(input, input.length, "rfc3389Cng", output), input.length);
		assert.deepEqual(expand.calls, []);
		assert.equal(endExpandEvent.mock.callCount(), 0);
	});

	it("passes decoded audio through after normal play", () => {
		const channels = 2;
		const { expand, normal } = setUp(16000, channels);
		const input = Int16Array.from({ length: 640 }, (_, i) => ((i * 7919) % 20001) - 10000);
		const output = new AudioMultiVector(channels);
		assert.equal(normal.process(input, input.length, "normal", output), input.length);
		assert.equal(output.size, 320);
		for (let i = 0; i < 320; i++) {
			assert.equal(output.channel(0).get(i), input[2 * i]);
			assert.equal(output.channel(1).get(i), input[2 * i + 1]);
		}
		assert.deepEqual(expand.calls, []);
	});

	it("cross-fades the decoded audio with itself after comfort noise", () => {
		const fs = 32000;
		const { normal } = setUp(fs, 1);
		const input = Int16Array.from({ length: 640 }, (_, i) => Math.round(10000 * Math.sin(i / 5)));
		const output = new AudioMultiVector(1);
		assert.equal(normal.process(input, input.length, "rfc3389Cng", output), input.length);
		for (let i = 0; i < input.length; i++) {
			assert.ok(Math.abs(output.channel(0).get(i) - (input[i] ?? 0)) <= 1);
		}
	});

	it("cross-fades the first 44 native samples after a 44.1 kHz concealment", () => {
		const { normal, expand } = setUp(44100, 2);
		expand.processOutput = new AudioMultiVector(2, 100);
		const input = Int16Array.from({ length: 882 }, (_, i) => (i % 2 === 0 ? 12000 : -8000));
		const output = new AudioMultiVector(2);
		assert.equal(normal.process(input, input.length, "expand", output), input.length);
		assert.equal(output.size, 441);
		for (let channel = 0; channel < 2; channel++) {
			const decoded = input[channel] ?? 0;
			for (let i = 0; i < 441; i++) {
				const gain = Math.trunc(16384 / 44) * (i + 1);
				const expected = i < 44 ? (gain * decoded + 8192) >> 14 : decoded;
				assert.equal(output.channel(channel).get(i), expected);
			}
		}
	});

	it("fades in from the concealment's level after expansion", () => {
		const fs = 8000;
		const bgn = new BackgroundNoise(1);
		const syncBuffer = new SyncBuffer(1, 1000);
		const statistics = new StatisticsCalculator();
		const expand = new Expand(bgn, syncBuffer, new RandomVector(), statistics, fs, 1);
		const normal = new Normal(fs, bgn, expand, statistics);
		syncBuffer.pushBackInterleaved(Int16Array.from({ length: 1000 }, (_, i) => Math.round(8000 * Math.sin(i / 3))));
		const concealment = new AudioMultiVector(1);
		for (let i = 0; i < 30; i++) {
			expand.process(concealment);
		}
		assert.ok(expand.muteFactor(0) < 16384);
		const input = new Int16Array(160).fill(10000);
		const output = new AudioMultiVector(1);
		normal.process(input, input.length, "expand", output);
		assert.equal(statistics.getLifetimeStatistics().delayedPacketOutageEvents, 1);
		const start = output.channel(0).get(20);
		const end = output.channel(0).get(159);
		assert.ok(start < end, `${start} then ${end}`);
		assert.ok(end > 9800 && end <= 10000, `${end}`);
	});
});
