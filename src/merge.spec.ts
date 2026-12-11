// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/merge_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AudioMultiVector } from "./audio-multi-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import { Expand } from "./expand.ts";
import { Merge } from "./merge.ts";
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

const NET_EQ_SYNC_BUFFER_LENGTH_MS = 720;

function mergeTest(testSampleRateHz = 8000, numChannels = 1) {
	const backgroundNoise = new BackgroundNoise(numChannels);
	const syncBuffer = new SyncBuffer(numChannels, (NET_EQ_SYNC_BUFFER_LENGTH_MS * testSampleRateHz) / 1000);
	const statistics = new StatisticsCalculator(new TickTimer());
	const expand = new Expand(backgroundNoise, syncBuffer, new RandomVector(), statistics, testSampleRateHz, numChannels);
	const merge = new Merge(testSampleRateHz, numChannels, expand, syncBuffer);
	for (let channel = 0; channel < numChannels; channel++) {
		syncBuffer.channel(channel).overwriteAt(speech(syncBuffer.size, testSampleRateHz), syncBuffer.size, 0);
	}
	syncBuffer.nextIndex -= Math.round((testSampleRateHz * 5) / 1000);
	assert.ok(syncBuffer.futureLength > 0);
	return { numChannels, syncBuffer, expand, merge };
}

describe("Merge", () => {
	it("CreateAndDestroy", () => {
		const fs = 8000;
		const channels = 1;
		const bgn = new BackgroundNoise(channels);
		const syncBuffer = new SyncBuffer(1, 1000);
		const randomVector = new RandomVector();
		const statistics = new StatisticsCalculator(new TickTimer());
		const expand = new Expand(bgn, syncBuffer, randomVector, statistics, fs, channels);
		new Merge(fs, channels, expand, syncBuffer);
	});

	for (const inputLen of [1, 2, 3, 80, 81, 160]) {
		it(`DifferentInputLengths/MergeTest.Process/${inputLen}`, () => {
			const { numChannels, expand, merge } = mergeTest();
			const output = new AudioMultiVector(numChannels);
			assert.equal(expand.process(output), 0);
			assert.ok(output.size > 0);
			output.clear();
			const input = new Int16Array(inputLen).fill(17);
			merge.process(input, inputLen, output);
			assert.ok(output.size > 0);
		});
	}

	it("needs 10 ms of each channel", () => {
		const syncBuffer = new SyncBuffer(2, 1000);
		const expand = new Expand(
			new BackgroundNoise(2),
			syncBuffer,
			new RandomVector(),
			new StatisticsCalculator(),
			48000,
			2,
		);
		assert.equal(new Merge(48000, 2, expand, syncBuffer).requiredFutureSamples(), 960);
	});

	it("does nothing with no input", () => {
		const { numChannels, syncBuffer, merge } = mergeTest();
		const before = syncBuffer.futureLength;
		const output = new AudioMultiVector(numChannels);
		assert.equal(merge.process(new Int16Array(0), 0, output), 0);
		assert.equal(output.size, 0);
		assert.equal(syncBuffer.futureLength, before);
	});

	for (const fs of [16000, 44100]) {
		it(`stitches stereo decoded audio to the concealment at ${fs} Hz`, () => {
			const { numChannels, syncBuffer, expand, merge } = mergeTest(fs, 2);
			const expanded = new AudioMultiVector(numChannels);
			expand.process(expanded);
			syncBuffer.pushBack(expanded);
			const oldLength = syncBuffer.futureLength;
			const input = speech(fs / 50, fs, 7);
			const interleaved = new Int16Array(input.length * 2);
			for (let i = 0; i < input.length; i++) {
				interleaved[2 * i] = input[i] ?? 0;
				interleaved[2 * i + 1] = -(input[i] ?? 0);
			}
			const output = new AudioMultiVector(numChannels);
			const newLength = merge.process(interleaved, interleaved.length, output);
			assert.equal(output.size, newLength);
			assert.ok(oldLength + newLength >= input.length);
			assert.equal(syncBuffer.futureLength, oldLength);
			for (let i = 1; i <= 10; i++) {
				for (let channel = 0; channel < numChannels; channel++) {
					const decoded = interleaved[2 * (input.length - i) + channel] ?? 0;
					assert.ok(Math.abs(output.channel(channel).get(output.size - i) - decoded) <= Math.abs(decoded) / 50 + 1);
				}
			}
		});
	}
});
