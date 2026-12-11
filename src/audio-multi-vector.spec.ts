// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/audio_multi_vector_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AudioMultiVector } from "./audio-multi-vector.ts";

const arrayLength = 10;

const channelContents = (vec: AudioMultiVector, channel: number) =>
	Array.from({ length: vec.size }, (_, i) => vec.channel(channel).get(i));

for (const numChannels of [1, 2, 5]) {
	const arrayInterleaved = new Int16Array(numChannels * arrayLength);
	for (let i = 0; i < arrayLength; ++i) {
		for (let j = 1; j <= numChannels; ++j) {
			arrayInterleaved[i * numChannels + j - 1] = j * 100 + i;
		}
	}

	describe(`AudioMultiVectorTest with ${numChannels} channels`, () => {
		it("CreateAndDestroy", () => {
			const vec1 = new AudioMultiVector(numChannels);
			assert.ok(vec1.empty);
			assert.equal(vec1.channels, numChannels);
			assert.equal(vec1.size, 0);

			const initialSize = 17;
			const vec2 = new AudioMultiVector(numChannels, initialSize);
			assert.ok(!vec2.empty);
			assert.equal(vec2.channels, numChannels);
			assert.equal(vec2.size, initialSize);
		});

		it("SubscriptOperator", () => {
			const vec = new AudioMultiVector(numChannels, arrayLength);
			for (let channel = 0; channel < numChannels; ++channel) {
				for (let i = 0; i < arrayLength; ++i) {
					vec.channel(channel).set(i, i);
					assert.equal(vec.channel(channel).get(i), i);
				}
			}
		});

		it("PushBackInterleavedAndCopy", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			const vecCopy = new AudioMultiVector(numChannels);
			vec.copyTo(vecCopy);
			assert.equal(vec.channels, numChannels);
			assert.equal(vec.size, arrayLength);
			assert.equal(vecCopy.channels, numChannels);
			assert.equal(vecCopy.size, arrayLength);
			for (let channel = 0; channel < numChannels; ++channel) {
				for (let i = 0; i < arrayLength; ++i) {
					assert.equal(vec.channel(channel).get(i), (channel + 1) * 100 + i);
					assert.equal(vecCopy.channel(channel).get(i), vec.channel(channel).get(i));
				}
			}

			vec.clear();
			assert.ok(vec.empty);
			vec.copyTo(vecCopy);
			assert.ok(vecCopy.empty);
		});

		it("CopyToNull", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			vec.copyTo(null);
		});

		it("PushBackVector", () => {
			const vec1 = new AudioMultiVector(numChannels, arrayLength);
			const vec2 = new AudioMultiVector(numChannels, arrayLength);
			for (let channel = 0; channel < numChannels; ++channel) {
				for (let i = 0; i < arrayLength; ++i) {
					vec1.channel(channel).set(i, i + 100 * channel);
					vec2.channel(channel).set(i, i + 100 * channel + arrayLength);
				}
			}
			vec1.pushBack(vec2);
			assert.equal(vec1.size, 2 * arrayLength);
			for (let channel = 0; channel < numChannels; ++channel) {
				assert.deepEqual(
					channelContents(vec1, channel),
					Array.from({ length: 2 * arrayLength }, (_, i) => i + 100 * channel),
				);
			}
		});

		it("PushBackFromIndex", () => {
			const vec1 = new AudioMultiVector(numChannels);
			vec1.pushBackInterleaved(arrayInterleaved);
			const vec2 = new AudioMultiVector(numChannels);
			vec2.pushBackFromIndex(vec1, arrayLength - 2);
			assert.equal(vec2.size, 2);
			for (let channel = 0; channel < numChannels; ++channel) {
				for (let i = 0; i < 2; ++i) {
					assert.equal(vec2.channel(channel).get(i), arrayInterleaved[channel + numChannels * (arrayLength - 2 + i)]);
				}
			}
		});

		it("Zeros", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			vec.zeros(2 * arrayLength);
			assert.equal(vec.channels, numChannels);
			assert.equal(vec.size, 2 * arrayLength);
			for (let channel = 0; channel < numChannels; ++channel) {
				assert.deepEqual(channelContents(vec, channel), new Array(2 * arrayLength).fill(0));
			}
		});

		it("ReadInterleaved", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			const output = new Int16Array(arrayInterleaved.length);
			const readSamples = 5;
			assert.equal(vec.readInterleaved(readSamples, output), numChannels * readSamples);
			assert.deepEqual([...output.subarray(0, readSamples)], [...arrayInterleaved.subarray(0, readSamples)]);
			assert.equal(vec.readInterleaved(arrayLength + 1, output), arrayInterleaved.length);
			assert.deepEqual([...output], [...arrayInterleaved]);
		});

		it("ReadInterleavedView", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			const samplesPerChannel = 5;
			const view = new Int16Array(samplesPerChannel * numChannels);
			assert.equal(vec.readInterleavedFromIndex(0, view), true);
			assert.deepEqual([...view], [...arrayInterleaved.subarray(0, view.length)]);
			assert.equal(vec.readInterleavedFromIndex(vec.size - 4, view), false);
		});

		it("PopFront", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			vec.popFront(1);
			assert.equal(vec.size, arrayLength - 1);
			const out = new Int16Array((arrayLength - 1) * numChannels);
			vec.readInterleaved(arrayLength - 1, out);
			assert.deepEqual([...out], [...arrayInterleaved.subarray(numChannels)]);
			vec.popFront(arrayLength);
			assert.equal(vec.size, 0);
		});

		it("PopBack", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			vec.popBack(1);
			assert.equal(vec.size, arrayLength - 1);
			const out = new Int16Array((arrayLength - 1) * numChannels);
			vec.readInterleaved(arrayLength - 1, out);
			assert.deepEqual([...out], [...arrayInterleaved.subarray(0, (arrayLength - 1) * numChannels)]);
			vec.popBack(arrayLength);
			assert.equal(vec.size, 0);
		});

		it("AssertSize", () => {
			const vec = new AudioMultiVector(numChannels, arrayLength);
			assert.equal(vec.size, arrayLength);
			vec.assertSize(0);
			vec.assertSize(arrayLength - 1);
			assert.equal(vec.size, arrayLength);
			vec.assertSize(arrayLength + 1);
			assert.equal(vec.size, arrayLength + 1);
			for (let channel = 0; channel < vec.channels; ++channel) {
				assert.equal(vec.channel(channel).size, arrayLength + 1);
			}
		});

		it("OverwriteAt", () => {
			const vec1 = new AudioMultiVector(numChannels);
			vec1.pushBackInterleaved(arrayInterleaved);
			const vec2 = new AudioMultiVector(numChannels);
			vec2.zeros(3);
			vec1.overwriteAt(vec2, 3, 5);
			assert.equal(vec1.size, arrayLength);
			for (let i = 0; i < arrayLength; ++i) {
				for (let channel = 0; channel < numChannels; ++channel) {
					const expected = i >= 5 && i <= 7 ? 0 : arrayInterleaved[i * numChannels + channel];
					assert.equal(vec1.channel(channel).get(i), expected);
				}
			}
		});

		it("CopyChannel", () => {
			if (numChannels < 2) {
				return;
			}
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(arrayInterleaved);
			const ref = new AudioMultiVector(numChannels);
			ref.pushBack(vec);
			vec.copyChannel(0, numChannels - 1);
			for (let channel = 0; channel < numChannels - 1; ++channel) {
				assert.deepEqual(channelContents(vec, channel), channelContents(ref, channel));
			}
			assert.deepEqual(channelContents(vec, numChannels - 1), channelContents(vec, 0));
		});

		it("PushBackEmptyArray", () => {
			const vec = new AudioMultiVector(numChannels);
			vec.pushBackInterleaved(new Int16Array(0));
			assert.ok(vec.empty);
		});

		it("cross-fades each channel and reads from the end", () => {
			const vec1 = new AudioMultiVector(numChannels, 4);
			const vec2 = new AudioMultiVector(numChannels);
			vec2.pushBackInterleaved(new Int16Array(4 * numChannels).fill(16384));
			vec1.crossFade(vec2, 2);
			assert.equal(vec1.size, 6);
			const out = new Int16Array(3 * numChannels);
			assert.equal(vec1.readInterleavedFromEnd(3, out), 3 * numChannels);
			for (let channel = 0; channel < numChannels; ++channel) {
				assert.deepEqual(
					[0, 1, 2].map((i) => out[i * numChannels + channel]),
					[10922, 16384, 16384],
				);
			}
		});
	});
}

describe("AudioMultiVector", () => {
	it("has from 1 to 16 channels", () => {
		assert.throws(() => new AudioMultiVector(0), RangeError);
		assert.throws(() => new AudioMultiVector(17), RangeError);
		assert.equal(new AudioMultiVector(16).channels, 16);
	});
});
