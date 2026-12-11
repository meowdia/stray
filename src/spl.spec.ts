// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc common_audio/signal_processing/signal_processing_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as spl from "./spl.ts";

const vector16 = Int16Array.of(1, -15511, 4323, 1963, spl.WORD16_MAX, 0, spl.WORD16_MIN + 5, -3333, 345);

describe("SplTest", () => {
	it("MacroTest", () => {
		assert.equal(spl.absW16(-3), 3);
		assert.equal(spl.absW32(-3), 3);
		const a = spl.WORD16_MAX >> 1;
		assert.equal(spl.shiftW32(a, 1), 32766);
	});

	it("InlineTest", () => {
		const a16 = 121;
		const b16 = -17;
		const a32 = 111121;
		const b32 = -1711;

		assert.equal(spl.getSizeInBits(a32), 17);

		assert.equal(spl.normW32(0), 0);
		assert.equal(spl.normW32(-1), 31);
		assert.equal(spl.normW32(spl.WORD32_MIN), 0);
		assert.equal(spl.normW32(a32), 14);

		assert.equal(spl.normW16(0), 0);
		assert.equal(spl.normW16(-1), 15);
		assert.equal(spl.normW16(spl.WORD16_MIN), 0);
		assert.equal(spl.normW16(b32), 4);
		for (let ii = 0; ii < 15; ++ii) {
			const value = 1 << ii;
			assert.equal(spl.normW16(value), 14 - ii);
			assert.equal(spl.normW16(-value), 15 - ii);
		}

		assert.equal(spl.normU32(0), 0);
		assert.equal(spl.normU32(0xffffffff), 0);
		assert.equal(spl.normU32(a32), 15);

		assert.equal(spl.addSatW16(a16, b16), 104);
		assert.equal(spl.subSatW16(a16, b16), 138);
	});

	it("AddSubSatW32", () => {
		const args = [-0x80000000, -0x7fffffff, -3, -2, -1, 0, 1, -1, 2, 3, 0x7ffffffe, 0x7fffffff];
		for (const a of args) {
			for (const b of args) {
				const sum = Math.max(-0x80000000, Math.min(0x7fffffff, a + b));
				const diff = Math.max(-0x80000000, Math.min(0x7fffffff, a - b));
				assert.equal(spl.addSatW32(a, b), sum, `${a} + ${b}`);
				assert.equal(spl.subSatW32(a, b), diff, `${a} - ${b}`);
			}
		}
	});

	it("CountLeadingZeros32", () => {
		assert.equal(spl.countLeadingZeros32(0), 32);
		for (let i = 0; i < 32; ++i) {
			const singleOne = 2 ** i;
			const allOnes = 2 * singleOne - 1;
			assert.equal(spl.countLeadingZeros32(singleOne), 31 - i);
			assert.equal(spl.countLeadingZeros32(allOnes), 31 - i);
		}
	});

	it("MathOperationsTest", () => {
		const A = 1134567892;
		const num = 117;
		const den = -5;
		assert.equal(spl.sqrtFloor(A), 33683);
		assert.equal(spl.divW32W16(num, den), -23);
		assert.equal(spl.divW32HiLow(128, 0, 256), 0);
	});

	it("BasicArrayOperationsTest", () => {
		const B = [4, 12, 133, 1100];
		const b16 = new Int16Array(4);
		const b32 = new Int32Array(4);
		const bTmp16 = new Int16Array(4);

		spl.memSetW16(b16, 3, 4);
		assert.deepEqual([...b16], [3, 3, 3, 3]);

		for (let kk = 0; kk < 4; ++kk) {
			b32[kk] = B[kk] ?? 0;
			b16[kk] = B[kk] ?? 0;
		}
		spl.vectorBitShiftW32ToW16(bTmp16, 4, b32, 1);
		assert.deepEqual(
			[...bTmp16],
			B.map((b) => b >> 1),
		);
		spl.vectorBitShiftW16(bTmp16, 4, b16, 1);
		assert.deepEqual(
			[...bTmp16],
			B.map((b) => b >> 1),
		);
	});

	it("MinMaxOperationsTest", () => {
		const size = 17;
		const vector16 = Int16Array.of(
			-1,
			7485,
			0,
			3333,
			-18283,
			0,
			12334,
			-29871,
			988,
			-3333,
			345,
			-456,
			222,
			999,
			888,
			8774,
			spl.WORD16_MIN,
		);
		const vector32 = Int32Array.of(
			-1,
			0,
			283211,
			3333,
			8712345,
			0,
			-3333,
			89345,
			-374585456,
			222,
			999,
			122345334,
			-12389756,
			-987329871,
			888,
			-2,
			spl.WORD32_MIN,
		);

		assert.equal(spl.maxAbsElementW16(vector16, size), spl.WORD16_MIN);
		assert.deepEqual(spl.minMaxW16(vector16, size), { minVal: spl.WORD16_MIN, maxVal: 12334 });

		vector16[size - 1] = spl.WORD16_MAX;
		vector32[size - 1] = spl.WORD32_MAX;
		assert.equal(spl.maxAbsValueW16(vector16, size), spl.WORD16_MAX);
		assert.equal(spl.maxAbsValueW32(vector32, size), spl.WORD32_MAX);
		assert.equal(spl.maxIndexW16(vector16, size), size - 1);
		assert.equal(spl.maxIndexW32(vector32, size), size - 1);
		assert.equal(spl.maxAbsElementW16(vector16, size), spl.WORD16_MAX);
		assert.deepEqual(spl.minMaxW16(vector16, size), { minVal: -29871, maxVal: spl.WORD16_MAX });

		vector16[1] = spl.WORD16_MAX;
		vector16[6] = spl.WORD16_MIN;
		vector16[11] = spl.WORD16_MIN;
		vector32[1] = spl.WORD32_MAX;
		vector32[6] = spl.WORD32_MIN;
		vector32[11] = spl.WORD32_MIN;
		assert.equal(spl.maxAbsValueW16(vector16, size), spl.WORD16_MAX);
		assert.equal(spl.maxAbsValueW32(vector32, size), spl.WORD32_MAX);
		assert.equal(spl.maxIndexW16(vector16, size), 1);
		assert.equal(spl.maxIndexW32(vector32, size), 1);
		assert.equal(spl.maxAbsElementW16(vector16, size), spl.WORD16_MIN);
		assert.deepEqual(spl.minMaxW16(vector16, size), { minVal: spl.WORD16_MIN, maxVal: spl.WORD16_MAX });

		const single = Int16Array.of(0);
		assert.equal(spl.maxAbsValueW16(single, 1), 0);
		assert.equal(spl.maxIndexW16(single, 1), 0);
		assert.equal(spl.maxAbsElementW16(single, 1), 0);
		assert.deepEqual(spl.minMaxW16(single, 1), { minVal: 0, maxVal: 0 });

		const two = Int16Array.of(spl.WORD16_MIN, spl.WORD16_MAX);
		assert.equal(spl.maxAbsValueW16(two, 2), spl.WORD16_MAX);
		assert.equal(spl.maxIndexW16(two, 2), 1);
		assert.equal(spl.maxAbsElementW16(two, 2), spl.WORD16_MIN);
		assert.deepEqual(spl.minMaxW16(two, 2), { minVal: spl.WORD16_MIN, maxVal: spl.WORD16_MAX });
	});

	it("AffineTransformVectorSaturates", () => {
		const samples = Int16Array.of(-32768, -16384, -1, 0, 1, 16384, 32767);
		spl.affineTransformVector(samples, samples, -2, 0, 0, samples.length);
		assert.deepEqual([...samples], [32767, 32767, 2, 0, -2, -32768, -32768]);

		const value = Int16Array.of(32767);
		spl.affineTransformVector(value, value, 1, 1, 0, 1);
		assert.equal(value[0], 32767);
		value[0] = -32768;
		spl.affineTransformVector(value, value, 1, -1, 0, 1);
		assert.equal(value[0], -32768);
	});

	it("AffineTransformVectorRoundsAndShifts", () => {
		const input = Int16Array.of(-32768, -3, -2, -1, 0, 1, 2, 3, 32767);
		const output = new Int16Array(input.length);
		spl.affineTransformVector(output, input, 3, 2, 2, input.length);
		assert.deepEqual([...output], [-24576, -2, -1, -1, 0, 1, 2, 2, 24575]);
	});

	it("VectorOperationsTest", () => {
		const B = [4, 12, 133, 1100];
		const b16 = Int16Array.from(B);
		const bTmp16 = new Int16Array(4);
		spl.affineTransformVector(bTmp16, b16, 3, 7, 2, 4);
		assert.deepEqual(
			[...bTmp16],
			B.map((b) => (b * 3 + 7) >> 2),
		);
		assert.equal(spl.scaleAndAddVectorsWithRound(b16, 3, b16, 2, 2, bTmp16, 4), 0);
		assert.deepEqual(
			[...bTmp16],
			B.map((b) => (b * 3 + b * 2 + 2) >> 2),
		);
	});

	it("EstimatorsTest", () => {
		const order = 2;
		const unstableFilter = Int32Array.of(4, 12, 133, 1100);
		const stableFilter = Int32Array.of(1100, 133, 12, 4);
		const lpc = new Int16Array(order + 2);
		const refl = new Int16Array(order + 2);
		assert.equal(spl.levinsonDurbin(unstableFilter, lpc, refl, order), 0);
		assert.equal(spl.levinsonDurbin(stableFilter, lpc, refl, order), 1);
		assert.deepEqual([...lpc], [4096, -497, 15, 0]);
		assert.deepEqual([...refl], [-3962, 123, 0, 0]);
	});

	it("FilterTest", () => {
		const filterOrder = 3;
		const A = Int16Array.of(1, 2, 33, 100);
		const B = Int16Array.of(4, 12, 133, 110);
		const dataIn = Int16Array.from(A);
		const dataOut = new Int16Array(4);

		spl.filterMAFastQ12(dataIn.subarray(filterOrder), dataOut, B, filterOrder + 1, 1);
		assert.equal(dataOut[0], 0);
		spl.filterARFastQ12(dataIn, dataOut.subarray(filterOrder), A, filterOrder + 1, 1);
		assert.equal(dataOut[filterOrder], 0);
	});

	it("FilterMAFastQ12SaturatesAfterOverflow", () => {
		const coefficients = Int16Array.of(32767, 32767, 32767);
		const positiveInput = Int16Array.of(32767, 32767, 32767);
		const negativeInput = Int16Array.of(-32768, -32768, -32768);
		const output = new Int16Array(1);
		// Three full-scale products sum to 3,221,028,867, exceeding int32.
		spl.filterMAFastQ12(positiveInput.subarray(2), output, coefficients, 3, 1);
		assert.equal(output[0], 32767);
		spl.filterMAFastQ12(negativeInput.subarray(2), output, coefficients, 3, 1);
		assert.equal(output[0], -32768);
	});

	it("DotProductWithScaleTest", () => {
		assert.equal(spl.dotProductWithScale(vector16, vector16, vector16.length, 2), 605362796);
	});

	it("CrossCorrelationTest", () => {
		const vector16b = Int16Array.of(1, 4323, 1963, spl.WORD16_MAX, spl.WORD16_MIN + 5, -3333, -876, 8483, 142);
		const vector32 = new Int32Array(3);
		spl.crossCorrelation(vector32, vector16, vector16b, 6, 3, 2, 1);
		assert.deepEqual([...vector32], [-266947903, -15579555, -171282001]);
	});

	it("reads before a subarray, as C reads before a pointer", () => {
		const signal = Int16Array.of(5, 6, 7, 1, 2, 3);
		const correlation = new Int32Array(3);
		spl.crossCorrelation(correlation, signal.subarray(3), signal.subarray(3), 3, 3, 0, -1);
		assert.deepEqual([...correlation], [1 + 4 + 9, 7 + 2 + 6, 6 + 7 * 2 + 3]);
		assert.deepEqual([...spl.behind(signal.subarray(3), 2)], [6, 7, 1, 2, 3]);
		assert.throws(() => spl.behind(signal.subarray(1), 2), RangeError);
	});

	it("downsamples with the history before the input", () => {
		const input = Int16Array.of(4096, 4096, 0, 0);
		const output = new Int16Array(1);
		assert.equal(spl.downsampleFast(input.subarray(2), 2, output, 1, Int16Array.of(4096, 4096), 2, 1, 0), 0);
		assert.equal(output[0], 4096);
		assert.equal(spl.downsampleFast(input.subarray(2), 2, output, 1, Int16Array.of(4096, 4096), 2, 1, 2), -1);
	});
});
