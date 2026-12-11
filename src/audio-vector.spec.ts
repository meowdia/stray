// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/audio_vector_unittest.cc.

import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { AudioVector } from "./audio-vector.ts";

const contents = (vec: AudioVector) => Array.from({ length: vec.size }, (_, i) => vec.get(i));

describe("AudioVectorTest", () => {
	let array: Int16Array;
	const arrayLength = 10;
	beforeEach(() => {
		array = Int16Array.from({ length: arrayLength }, (_, i) => i);
	});

	it("CreateAndDestroy", () => {
		const vec1 = new AudioVector();
		assert.ok(vec1.empty);
		assert.equal(vec1.size, 0);

		const initialSize = 17;
		const vec2 = new AudioVector(initialSize);
		assert.ok(!vec2.empty);
		assert.equal(vec2.size, initialSize);
	});

	it("SubscriptOperator", () => {
		const vec = new AudioVector(arrayLength);
		for (let i = 0; i < arrayLength; ++i) {
			vec.set(i, i);
			assert.equal(vec.get(i), i);
		}
	});

	it("PushBackAndCopy", () => {
		const vec = new AudioVector();
		const vecCopy = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.copyTo(vecCopy);
		assert.equal(vec.size, arrayLength);
		assert.equal(vecCopy.size, arrayLength);
		assert.deepEqual(contents(vec), [...array]);
		assert.deepEqual(contents(vecCopy), [...array]);

		vec.clear();
		assert.ok(vec.empty);

		vec.copyTo(vecCopy);
		assert.ok(vecCopy.empty);
	});

	it("CopyTo", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		assert.equal(vec.size, 10);

		const view = new Int16Array(10);
		assert.equal(vec.copyTo(1, view), false);
		assert.equal(vec.copyTo(0, view), true);
		assert.equal(view[5], 5);

		vec.popFront(2);
		vec.pushBack(Int16Array.of(20, 21), 2);

		assert.equal(vec.copyTo(0, view), true);
		assert.equal(view[0], 2);
		assert.equal(view[8], 20);
		assert.equal(view[9], 21);
	});

	it("PushBackVector", () => {
		const length = 10;
		const vec1 = new AudioVector(length);
		const vec2 = new AudioVector(length);
		for (let i = 0; i < length; ++i) {
			vec1.set(i, i);
			vec2.set(i, i + length);
		}
		vec1.pushBack(vec2);
		assert.equal(vec1.size, 2 * length);
		assert.deepEqual(
			contents(vec1),
			Array.from({ length: 2 * length }, (_, i) => i),
		);
	});

	it("PushFront", () => {
		const vec = new AudioVector();
		vec.pushFront(array, arrayLength);
		assert.equal(vec.size, arrayLength);
		assert.deepEqual(contents(vec), [...array]);
	});

	it("PushFrontVector", () => {
		const length = 10;
		const vec1 = new AudioVector(length);
		const vec2 = new AudioVector(length);
		for (let i = 0; i < length; ++i) {
			vec1.set(i, i);
			vec2.set(i, i + length);
		}
		vec2.pushFront(vec1);
		assert.equal(vec2.size, 2 * length);
		assert.deepEqual(
			contents(vec2),
			Array.from({ length: 2 * length }, (_, i) => i),
		);
	});

	it("PopFront", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.popFront(1);
		assert.equal(vec.size, arrayLength - 1);
		assert.deepEqual(contents(vec), [...array.subarray(1)]);
		vec.popFront(arrayLength);
		assert.equal(vec.size, 0);
	});

	it("PopBack", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.popBack(1);
		assert.equal(vec.size, arrayLength - 1);
		assert.deepEqual(contents(vec), [...array.subarray(0, arrayLength - 1)]);
		vec.popBack(arrayLength);
		assert.equal(vec.size, 0);
	});

	it("Extend", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.extend(5);
		assert.equal(vec.size, arrayLength + 5);
		assert.deepEqual(contents(vec).slice(arrayLength), [0, 0, 0, 0, 0]);
	});

	const newArray = Int16Array.of(100, 101, 102, 103, 104);

	it("InsertAt", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.insertAt(newArray, 5, 5);
		assert.deepEqual(contents(vec), [0, 1, 2, 3, 4, 100, 101, 102, 103, 104, 5, 6, 7, 8, 9]);
	});

	it("InsertZerosAt", () => {
		const vec = new AudioVector();
		const vecRef = new AudioVector();
		vec.pushBack(array, arrayLength);
		vecRef.pushBack(array, arrayLength);
		vec.insertZerosAt(5, 5);
		vecRef.insertAt(new Int16Array(5), 5, 5);
		assert.equal(vec.size, vecRef.size);
		assert.deepEqual(contents(vec), contents(vecRef));
	});

	it("InsertAtBeginning", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.insertAt(newArray, 5, 0);
		assert.deepEqual(contents(vec), [100, 101, 102, 103, 104, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
	});

	it("InsertAtEnd", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.insertAt(newArray, 5, arrayLength);
		assert.deepEqual(contents(vec), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 100, 101, 102, 103, 104]);
	});

	it("InsertBeyondEnd", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.insertAt(newArray, 5, arrayLength + 10);
		assert.deepEqual(contents(vec), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 100, 101, 102, 103, 104]);
	});

	it("OverwriteAt", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.overwriteAt(newArray, 5, 2);
		assert.deepEqual(contents(vec), [0, 1, 100, 101, 102, 103, 104, 7, 8, 9]);
	});

	it("OverwriteBeyondEnd", () => {
		const vec = new AudioVector();
		vec.pushBack(array, arrayLength);
		vec.overwriteAt(newArray, 5, arrayLength - 2);
		assert.equal(vec.size, arrayLength - 2 + 5);
		assert.deepEqual(contents(vec), [0, 1, 2, 3, 4, 5, 6, 7, 100, 101, 102, 103, 104]);
	});

	it("CrossFade", () => {
		const length = 100;
		const fadeLength = 10;
		const vec1 = new AudioVector(length);
		const vec2 = new AudioVector(length);
		for (let i = 0; i < length; ++i) {
			vec1.set(i, 0);
			vec2.set(i, 100);
		}
		vec1.crossFade(vec2, fadeLength);
		assert.equal(vec1.size, 2 * length - fadeLength);
		for (let i = 0; i < length - fadeLength; ++i) {
			assert.equal(vec1.get(i), 0);
		}
		for (let i = 0; i < fadeLength; ++i) {
			const expected = Math.trunc(((i + 1) * 100) / (fadeLength + 1));
			assert.ok(Math.abs(vec1.get(length - fadeLength + i) - expected) <= 1);
		}
		for (let i = length; i < vec1.size; ++i) {
			assert.equal(vec1.get(i), 100);
		}
	});

	it("keeps its contents as it wraps round and grows, and copies them out either way", () => {
		const vec = new AudioVector();
		const expected: number[] = [];
		let next = 0;
		for (let round = 0; round < 50; round++) {
			const n = (round * 7) % 23;
			const block = Int16Array.from({ length: n }, () => next++);
			if (round % 3 === 0) {
				vec.pushFront(block, n);
				expected.unshift(...block);
			} else {
				vec.pushBack(block, n);
				expected.push(...block);
			}
			const drop = (round * 5) % 11;
			vec.popFront(drop);
			expected.splice(0, drop);
			assert.deepEqual(contents(vec), expected);
		}
		const out = new Int16Array(expected.length);
		vec.copyTo(expected.length, 0, out);
		assert.deepEqual([...out], expected);
		vec.set(0, 40000);
		assert.equal(vec.get(0), 40000 - 65536);
	});
});
