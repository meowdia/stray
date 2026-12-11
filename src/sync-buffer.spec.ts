// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/sync_buffer_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AudioMultiVector } from "./audio-multi-vector.ts";
import { SyncBuffer } from "./sync-buffer.ts";

function newData(channels: number, length: number, first: number) {
	const data = new AudioMultiVector(channels, length);
	for (let channel = 0; channel < channels; ++channel) {
		for (let i = 0; i < length; ++i) {
			data.channel(channel).set(i, first + i);
		}
	}
	return data;
}

describe("SyncBuffer", () => {
	it("CreateAndDestroy", () => {
		const len = 10;
		const channels = 2;
		const syncBuffer = new SyncBuffer(channels, len);
		assert.equal(syncBuffer.channels, channels);
		assert.equal(syncBuffer.size, len);
		assert.equal(syncBuffer.nextIndex, len);
		for (let channel = 0; channel < channels; ++channel) {
			for (let i = 0; i < len; ++i) {
				assert.equal(syncBuffer.channel(channel).get(i), 0);
			}
		}
	});

	it("SetNextIndex", () => {
		const len = 100;
		const syncBuffer = new SyncBuffer(2, len);
		syncBuffer.nextIndex = 0;
		assert.equal(syncBuffer.nextIndex, 0);
		syncBuffer.nextIndex = len / 2;
		assert.equal(syncBuffer.nextIndex, len / 2);
		syncBuffer.nextIndex = len;
		assert.equal(syncBuffer.nextIndex, len);
		syncBuffer.nextIndex = len + 1;
		assert.equal(syncBuffer.nextIndex, len);
	});

	it("PushBackAndFlush", () => {
		const len = 100;
		const channels = 2;
		const syncBuffer = new SyncBuffer(channels, len);
		const newLen = 10;
		const data = newData(channels, newLen, 0);
		syncBuffer.pushBack(data);
		assert.equal(syncBuffer.size, len);
		assert.equal(syncBuffer.nextIndex, len - newLen);
		for (let channel = 0; channel < channels; ++channel) {
			for (let i = 0; i < newLen; ++i) {
				assert.equal(syncBuffer.channel(channel).get(syncBuffer.nextIndex + i), data.channel(channel).get(i));
			}
		}
		syncBuffer.flush();
		assert.equal(syncBuffer.size, len);
		assert.equal(syncBuffer.nextIndex, len);
		for (let channel = 0; channel < channels; ++channel) {
			for (let i = 0; i < len; ++i) {
				assert.equal(syncBuffer.channel(channel).get(i), 0);
			}
		}
	});

	it("PushFrontZeros", () => {
		const len = 100;
		const channels = 2;
		const syncBuffer = new SyncBuffer(channels, len);
		const newLen = 10;
		syncBuffer.pushBack(newData(channels, newLen, 1000));
		assert.equal(syncBuffer.size, len);
		syncBuffer.pushFrontZeros(newLen - 1);
		assert.equal(syncBuffer.size, len);
		assert.equal(syncBuffer.nextIndex, len - 1);
		for (let channel = 0; channel < channels; ++channel) {
			for (let i = 0; i < newLen - 1; ++i) {
				assert.equal(syncBuffer.channel(channel).get(i), 0);
			}
			assert.equal(syncBuffer.channel(channel).get(syncBuffer.nextIndex), 1000);
		}
	});

	it("GetNextAudioInterleaved", () => {
		const len = 100;
		const channels = 2;
		const syncBuffer = new SyncBuffer(channels, len);
		const newLen = 10;
		const data = newData(channels, newLen, 0);
		syncBuffer.pushBack(data);
		const samples = newLen / 2;
		const output1 = new Int16Array(samples * channels);
		assert.equal(syncBuffer.getNextAudioInterleaved(samples, output1), true);
		const output2 = new Int16Array(samples * channels);
		assert.equal(syncBuffer.getNextAudioInterleaved(samples, output2), true);
		for (let i = 0; i < samples; ++i) {
			for (let channel = 0; channel < channels; ++channel) {
				assert.equal(output1[i * channels + channel], data.channel(channel).get(i));
				assert.equal(output2[i * channels + channel], data.channel(channel).get(samples + i));
			}
		}
	});

	it("reads nothing, and stays where it is, when there is not enough to play", () => {
		const syncBuffer = new SyncBuffer(1, 20);
		syncBuffer.nextIndex = 15;
		const output = new Int16Array(8).fill(7);
		assert.equal(syncBuffer.getNextAudioInterleaved(6, output), false);
		assert.deepEqual([...output], [7, 7, 7, 7, 7, 7, 7, 7]);
		assert.equal(syncBuffer.getNextAudioInterleaved(2, output), true);
		assert.deepEqual([...output.subarray(2)], [7, 7, 7, 7, 7, 7]);
		syncBuffer.nextIndex = 15;
		assert.equal(syncBuffer.nextIndex, 15);
		assert.equal(syncBuffer.futureLength, 5);
	});

	it("drops what was not played when more is pushed than was played", () => {
		const syncBuffer = new SyncBuffer(1, 20);
		syncBuffer.nextIndex = 5;
		syncBuffer.dtmfIndex = 8;
		syncBuffer.pushBack(newData(1, 6, 1));
		assert.equal(syncBuffer.nextIndex, 0);
		assert.equal(syncBuffer.dtmfIndex, 2);
		syncBuffer.pushBackInterleaved(Int16Array.of(9, 9, 9));
		assert.equal(syncBuffer.nextIndex, 0);
		assert.equal(syncBuffer.dtmfIndex, 0);
		assert.equal(syncBuffer.size, 20);
	});

	it("inserts zeros, replaces samples and keeps its size", () => {
		const syncBuffer = new SyncBuffer(1, 6);
		syncBuffer.replaceAtIndex(newData(1, 4, 1), 1);
		syncBuffer.insertZerosAtIndex(2, 3);
		assert.deepEqual(
			Array.from({ length: syncBuffer.size }, (_, i) => syncBuffer.channel(0).get(i)),
			[0, 1, 2, 0, 0, 3],
		);
		syncBuffer.replaceAtIndex(newData(1, 4, 7), 4, 4);
		assert.deepEqual(
			Array.from({ length: syncBuffer.size }, (_, i) => syncBuffer.channel(0).get(i)),
			[0, 1, 2, 0, 7, 8],
		);
	});

	it("wraps its end timestamp as a uint32", () => {
		const syncBuffer = new SyncBuffer(1, 1);
		syncBuffer.endTimestamp = 0xfffffff0;
		syncBuffer.increaseEndTimestamp(0x20);
		assert.equal(syncBuffer.endTimestamp, 0x10);
	});
});
