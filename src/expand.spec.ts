// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/expand_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AudioMultiVector } from "./audio-multi-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import { Expand, ExpandFactory } from "./expand.ts";
import { Merge } from "./merge.ts";
import { Normal } from "./normal.ts";
import { RandomVector } from "./random-vector.ts";
import { StatisticsCalculator } from "./statistics-calculator.ts";
import { SyncBuffer } from "./sync-buffer.ts";
import { TickTimer } from "./tick-timer.ts";

function speech(samples: number, rateHz: number, seed = 1) {
	let state = seed;
	const random = () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 2 ** 32 - 0.5;
	};
	let phase = 0;
	return Int16Array.from({ length: samples }, (_, i) => {
		const pitchHz = 140 + 30 * Math.sin((2 * Math.PI * i) / rateHz);
		phase += (2 * Math.PI * pitchHz) / rateHz;
		const voiced = 6000 * Math.sin(phase) + 3000 * Math.sin(2 * phase + 1) + 1500 * Math.sin(3 * phase + 2);
		return Math.round(voiced + 300 * random());
	});
}

class FakeStatisticsCalculator extends StatisticsCalculator {
	lastOutageDurationSamples = 0;

	override logDelayedPacketOutageEvent(numSamples: number, _fsHz: number) {
		this.lastOutageDurationSamples = numSamples;
	}
}

const NET_EQ_SYNC_BUFFER_LENGTH_MS = 720;

function expandTest() {
	const testSampleRateHz = 32000;
	const numChannels = 1;
	const backgroundNoise = new BackgroundNoise(numChannels);
	const syncBuffer = new SyncBuffer(numChannels, (NET_EQ_SYNC_BUFFER_LENGTH_MS * testSampleRateHz) / 1000);
	const randomVector = new RandomVector();
	const statistics = new FakeStatisticsCalculator(new TickTimer());
	const expand = new Expand(backgroundNoise, syncBuffer, randomVector, statistics, testSampleRateHz, numChannels);
	syncBuffer.channel(0).overwriteAt(speech(syncBuffer.size, testSampleRateHz), syncBuffer.size, 0);
	return { numChannels, syncBuffer, statistics, expand };
}

function expandUntilMuted(numChannels: number, expand: Expand) {
	assert.equal(expand.muted, false, "Instance is muted from the start");
	const output = new AudioMultiVector(numChannels);
	let numCalls = 0;
	while (!expand.muted) {
		assert.ok(numCalls++ < 1000, "Test timed out");
		assert.equal(expand.process(output), 0);
	}
}

describe("Expand", () => {
	it("CreateAndDestroy", () => {
		const fs = 8000;
		const channels = 1;
		const bgn = new BackgroundNoise(channels);
		const syncBuffer = new SyncBuffer(1, 1000);
		const randomVector = new RandomVector();
		const statistics = new StatisticsCalculator(new TickTimer());
		new Expand(bgn, syncBuffer, randomVector, statistics, fs, channels);
	});

	it("CreateUsingFactory", () => {
		const fs = 8000;
		const channels = 1;
		const bgn = new BackgroundNoise(channels);
		const syncBuffer = new SyncBuffer(1, 1000);
		const randomVector = new RandomVector();
		const statistics = new StatisticsCalculator(new TickTimer());
		const expandFactory = new ExpandFactory();
		const expand = expandFactory.create(bgn, syncBuffer, randomVector, statistics, fs, channels);
		assert.ok(expand instanceof Expand);
	});

	it("DelayedPacketOutage", () => {
		const { numChannels, statistics, expand } = expandTest();
		const output = new AudioMultiVector(numChannels);
		let sumOutputLenSamples = 0;
		for (let i = 0; i < 10; ++i) {
			assert.equal(expand.process(output), 0);
			assert.ok(output.size > 0);
			sumOutputLenSamples += output.size;
			assert.equal(statistics.lastOutageDurationSamples, 0);
		}
		expand.setParametersForNormalAfterExpand();
		assert.equal(statistics.lastOutageDurationSamples, sumOutputLenSamples);
	});

	it("LostPacketOutage", () => {
		const { numChannels, statistics, expand } = expandTest();
		const output = new AudioMultiVector(numChannels);
		for (let i = 0; i < 10; ++i) {
			assert.equal(expand.process(output), 0);
			assert.ok(output.size > 0);
			assert.equal(statistics.lastOutageDurationSamples, 0);
		}
		expand.setParametersForMergeAfterExpand();
		assert.equal(statistics.lastOutageDurationSamples, 0);
	});

	it("CheckOutageStatsAfterReset", () => {
		const { numChannels, statistics, expand } = expandTest();
		const output = new AudioMultiVector(numChannels);
		let sumOutputLenSamples = 0;
		for (let i = 0; i < 10; ++i) {
			assert.equal(expand.process(output), 0);
			assert.ok(output.size > 0);
			sumOutputLenSamples += output.size;
			if (i === 5) {
				expand.reset();
				sumOutputLenSamples = 0;
			}
			assert.equal(statistics.lastOutageDurationSamples, 0);
		}
		expand.setParametersForNormalAfterExpand();
		assert.equal(statistics.lastOutageDurationSamples, sumOutputLenSamples);
	});

	it("Muted", () => {
		const { numChannels, expand } = expandTest();
		expandUntilMuted(numChannels, expand);
		expand.reset();
		assert.equal(expand.muted, false);

		expandUntilMuted(numChannels, expand);
		expand.setParametersForMergeAfterExpand();
		assert.equal(expand.muted, false);

		expand.reset();
		expandUntilMuted(numChannels, expand);
		expand.setParametersForNormalAfterExpand();
		assert.equal(expand.muted, false);
	});

	it("repeats a pitch period of the audio before it, and fades it out", () => {
		const { numChannels, syncBuffer, expand } = expandTest();
		assert.equal(expand.overlapLength, 20);
		assert.equal(expand.maxLag, 0);
		const output = new AudioMultiVector(numChannels);
		expand.process(output);
		assert.ok(expand.maxLag >= 80 && expand.maxLag <= 480, `maxLag ${expand.maxLag}`);
		assert.ok(output.size >= 80 && output.size <= expand.maxLag);
		const level = (from: number, to: number, get: (i: number) => number) => {
			let peak = 0;
			for (let i = from; i < to; i++) {
				peak = Math.max(peak, Math.abs(get(i)));
			}
			return peak;
		};
		const before = level(syncBuffer.size - 640, syncBuffer.size, (i) => syncBuffer.channel(0).get(i));
		const first = level(0, output.size, (i) => output.channel(0).get(i));
		assert.ok(first > before / 2 && first < before * 2, `${first} against ${before}`);
		assert.equal(expand.muteFactor(0) <= 16384, true);
		let previous = expand.muteFactor(0);
		for (let i = 0; i < 40; i++) {
			expand.process(output);
			assert.ok(expand.muteFactor(0) <= previous);
			previous = expand.muteFactor(0);
		}
		assert.ok(previous < 16384 / 2);
	});

	it("conceals each channel from its own history", () => {
		const fs = 16000;
		const bgn = new BackgroundNoise(2);
		const syncBuffer = new SyncBuffer(2, 4000);
		syncBuffer.channel(0).overwriteAt(speech(4000, fs, 1), 4000, 0);
		const expand = new Expand(bgn, syncBuffer, new RandomVector(), new StatisticsCalculator(), fs, 2);
		const output = new AudioMultiVector(2);
		expand.process(output);
		assert.ok(output.size > 0);
		let left = 0;
		let right = 0;
		for (let i = 0; i < output.size; i++) {
			left = Math.max(left, Math.abs(output.channel(0).get(i)));
			right = Math.max(right, Math.abs(output.channel(1).get(i)));
		}
		assert.ok(left > 1000);
		assert.equal(right, 0);
	});

	it("continues a native stereo pitch period at 44.1 kHz", () => {
		const fs = 44100;
		const period = 383;
		const syncBuffer = new SyncBuffer(2, Math.round((32 * fs) / 1000));
		const sample = (i: number, channel: number) => {
			const phase = (2 * Math.PI * (i % period)) / period + channel;
			return Math.round(6000 * Math.sin(phase) + 1900 * Math.cos(85 * phase));
		};
		for (let channel = 0; channel < 2; ++channel) {
			const history = Int16Array.from({ length: syncBuffer.size }, (_, i) => sample(i, channel));
			syncBuffer.channel(channel).overwriteAt(history, history.length, 0);
		}
		const expand = new Expand(
			new BackgroundNoise(2),
			syncBuffer,
			new RandomVector(),
			new StatisticsCalculator(),
			fs,
			2,
		);
		const output = new AudioMultiVector(2);
		expand.process(output);
		assert.equal(expand.overlapLength, 28);
		assert.equal(output.size, period);
		assert.ok(Number.isInteger(expand.maxLag));
		for (let channel = 0; channel < 2; ++channel) {
			for (let i = 0; i < period; ++i) {
				assert.ok(Math.abs(output.channel(channel).get(i) - sample(syncBuffer.size + i, channel)) < 64);
			}
		}
	});

	it("only runs at NetEq's sample rates", () => {
		const make = (fs: number, channels: number) =>
			new Expand(
				new BackgroundNoise(1),
				new SyncBuffer(1, 1000),
				new RandomVector(),
				new StatisticsCalculator(),
				fs,
				channels,
			);
		assert.throws(() => make(22050, 1), RangeError);
		assert.throws(() => make(16000, 0), RangeError);
		assert.throws(() => make(16000, 1).muteFactor(1), RangeError);
	});

	it("can be subclassed", () => {
		class SilentExpand extends Expand {
			calls: string[] = [];

			override process(output: AudioMultiVector) {
				this.calls.push(`process ${this.fsHz} ${this.numChannels} ${this.firstExpand}`);
				this.firstExpand = false;
				output.assertSize(this.overlapLength * 4);
				this.consecutiveExpands++;
				return 0;
			}

			override reset() {
				this.calls.push("reset");
				super.reset();
			}

			override setParametersForMergeAfterExpand() {
				this.calls.push("merge");
			}

			override setParametersForNormalAfterExpand() {
				this.calls.push("normal");
			}

			override get overlapLength() {
				return 40;
			}

			get tooMany() {
				return this.tooManyExpands();
			}
		}

		const fs = 8000;
		const bgn = new BackgroundNoise(1);
		const syncBuffer = new SyncBuffer(1, 1000);
		const statistics = new StatisticsCalculator();
		const expand = new SilentExpand(bgn, syncBuffer, new RandomVector(), statistics, fs, 1);
		assert.deepEqual(expand.calls, []);
		assert.equal(expand.tooMany, false);

		syncBuffer.nextIndex = syncBuffer.size - expand.overlapLength;
		const merge = new Merge(fs, 1, expand, syncBuffer);
		const output = new AudioMultiVector(1);
		const input = speech(160, fs);
		merge.process(input, input.length, output);
		assert.deepEqual(expand.calls, ["merge", "process 8000 1 true"]);

		const normal = new Normal(fs, bgn, expand, statistics);
		const normalOutput = new AudioMultiVector(1);
		assert.equal(normal.process(input, input.length, "expand", normalOutput), input.length);
		assert.deepEqual(expand.calls.slice(2), ["normal", "process 8000 1 false", "reset"]);
		assert.ok(Math.abs(normalOutput.channel(0).get(0)) <= Math.abs(input[0] ?? 0) / 8 + 1);
		assert.ok(Math.abs(input[0] ?? 0) > 1000);
	});
});
