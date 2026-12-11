// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2022 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc api/numerics/sequence_number_unwrapper_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SeqNumUnwrapper } from "./sequence-number-unwrapper.ts";

describe("SeqNumUnwrapper", () => {
	it("PreserveStartValue", () => {
		const unwrapper = new SeqNumUnwrapper(2 ** 8);
		assert.equal(unwrapper.unwrap(123), 123);
	});

	it("ForwardWrap", () => {
		const unwrapper = new SeqNumUnwrapper(2 ** 8);
		assert.equal(unwrapper.unwrap(255), 255);
		assert.equal(unwrapper.unwrap(0), 256);
	});

	it("ForwardWrapWithDivisor", () => {
		const unwrapper = new SeqNumUnwrapper(33);
		assert.equal(unwrapper.unwrap(30), 30);
		assert.equal(unwrapper.unwrap(3), 36);
	});

	it("BackWardWrap", () => {
		const unwrapper = new SeqNumUnwrapper(2 ** 8);
		assert.equal(unwrapper.unwrap(0), 0);
		assert.equal(unwrapper.unwrap(254), -2);
	});

	it("BackWardWrapWithDivisor", () => {
		const unwrapper = new SeqNumUnwrapper(33);
		assert.equal(unwrapper.unwrap(0), 0);
		assert.equal(unwrapper.unwrap(31), -2);
	});

	it("Unwrap", () => {
		const unwrapper = new SeqNumUnwrapper(2 ** 16);
		const max = 2 ** 16 - 1;
		const maxDist = Math.trunc(max / 2) + 1;
		assert.equal(unwrapper.unwrap(0), 0);
		assert.equal(unwrapper.unwrap(maxDist), maxDist);
		assert.equal(unwrapper.unwrap(0), 0);
		assert.equal(unwrapper.unwrap(maxDist), maxDist);
		assert.equal(unwrapper.unwrap(max), max);
		assert.equal(unwrapper.unwrap(0), max + 1);
		assert.equal(unwrapper.unwrap(max), max);
		assert.equal(unwrapper.unwrap(maxDist), maxDist);
		assert.equal(unwrapper.unwrap(0), 0);
	});

	it("UnwrapOddDivisor", () => {
		const unwrapper = new SeqNumUnwrapper(11);
		assert.equal(unwrapper.unwrap(10), 10);
		assert.equal(unwrapper.unwrap(0), 11);
		assert.equal(unwrapper.unwrap(5), 16);
		assert.equal(unwrapper.unwrap(10), 21);
		assert.equal(unwrapper.unwrap(0), 22);
		assert.equal(unwrapper.unwrap(6), 17);
		assert.equal(unwrapper.unwrap(1), 12);
		assert.equal(unwrapper.unwrap(7), 7);
		assert.equal(unwrapper.unwrap(2), 2);
		assert.equal(unwrapper.unwrap(0), 0);
	});

	it("ManyForwardWraps", () => {
		const largeNumber = 4711;
		const maxStep = Math.trunc(largeNumber / 2);
		const unwrapper = new SeqNumUnwrapper(largeNumber);
		let next = 0;
		let expected = 0;
		for (let i = 0; i < 100 * 2 + 1; i++) {
			assert.equal(unwrapper.unwrap(next), expected);
			expected += maxStep;
			next = (next + maxStep) % largeNumber;
		}
	});

	it("ManyBackwardWraps", () => {
		const largeNumber = 4711;
		const maxStep = Math.trunc(largeNumber / 2);
		const unwrapper = new SeqNumUnwrapper(largeNumber);
		let next = 0;
		let expected = 0;
		for (let i = 0; i < 100 * 2 + 1; i++) {
			assert.equal(unwrapper.unwrap(next), expected);
			expected -= maxStep;
			next = (next + maxStep + 1) % largeNumber;
		}
	});

	it("Reset", () => {
		const max = 2 ** 16 - 1;
		const maxStep = Math.trunc(max / 2);
		const unwrapper = new SeqNumUnwrapper(2 ** 16);
		assert.equal(unwrapper.unwrap(10), 10);
		assert.equal(unwrapper.unwrap(maxStep + 10), maxStep + 10);
		assert.equal(unwrapper.peekUnwrap(2), max + 3);
		unwrapper.reset();
		assert.equal(unwrapper.peekUnwrap(2), 2);
	});

	it("PeekUnwrap", () => {
		const max = 2 ** 16 - 1;
		const maxStep = Math.trunc(max / 2);
		const maxDist = maxStep + 1;
		const unwrapper = new SeqNumUnwrapper(2 ** 16);
		assert.equal(unwrapper.peekUnwrap(10), 10);
		assert.equal(unwrapper.peekUnwrap(maxDist + 10), maxDist + 10);
		assert.equal(unwrapper.unwrap(10), 10);
		assert.equal(unwrapper.peekUnwrap(12), 12);
		assert.equal(unwrapper.unwrap(maxDist + 12), -maxDist + 12);
		unwrapper.reset();
		assert.equal(unwrapper.unwrap(maxStep), maxStep);
		assert.equal(unwrapper.unwrap(2 * maxStep), 2 * maxStep);
		assert.equal(unwrapper.peekUnwrap(0), max + 1);
		assert.equal(unwrapper.peekUnwrap(max - 3), max - 3);
	});
});
