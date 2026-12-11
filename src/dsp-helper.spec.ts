// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/dsp_helper_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AudioMultiVector } from "./audio-multi-vector.ts";
import { AudioVector } from "./audio-vector.ts";
import { crossCorrelationWithAutoShift } from "./cross-correlation.ts";
import { DspHelper, downsample44100To4kHz } from "./dsp-helper.ts";

describe("DspHelper", () => {
	it("RampSignalArray", () => {
		const len = 100;
		const input = new Int16Array(len).fill(1000);
		const output = new Int16Array(len);
		const startFactor = 0;
		const increment = Math.trunc((16384 << 6) / len);

		let stopFactor = DspHelper.rampSignal(input, len, startFactor, increment, output);
		assert.equal(stopFactor, 16383);
		for (let i = 0; i < len; ++i) {
			assert.equal(output[i], Math.trunc((1000 * i) / len));
		}

		stopFactor = DspHelper.rampSignal(input, len, startFactor, increment);
		assert.equal(stopFactor, 16383);
		for (let i = 0; i < len; ++i) {
			assert.equal(input[i], Math.trunc((1000 * i) / len));
		}
	});

	it("RampSignalAudioMultiVector", () => {
		const len = 100;
		const channels = 5;
		const input = new AudioMultiVector(channels, len * 3);
		for (let i = 0; i < len * 3; ++i) {
			for (let channel = 0; channel < channels; ++channel) {
				input.channel(channel).set(i, 1000);
			}
		}
		const startIndex = len;
		const startFactor = 0;
		const increment = Math.trunc((16384 << 6) / len);

		const stopFactor = DspHelper.rampSignal(input, startIndex, len, startFactor, increment);
		assert.equal(stopFactor, 16383);
		for (let channel = 0; channel < channels; ++channel) {
			const vector = input.channel(channel);
			for (let i = 0; i < len; ++i) {
				assert.equal(vector.get(i), 1000);
			}
			for (let i = len; i < 2 * len; ++i) {
				assert.equal(vector.get(i), Math.trunc((1000 * (i - len)) / len));
			}
			for (let i = 2 * len; i < 3 * len; ++i) {
				assert.equal(vector.get(i), 1000);
			}
		}
	});

	it("ramps an AudioVector, and leaves an AudioMultiVector alone when the ramp does not fit", () => {
		const vector = new AudioVector(4);
		for (let i = 0; i < 4; i++) {
			vector.set(i, 16384);
		}
		assert.equal(DspHelper.rampSignal(vector, 1, 2, 8192, 1 << 18), 16384);
		assert.deepEqual([vector.get(0), vector.get(1), vector.get(2), vector.get(3)], [16384, 8192, 12288, 16384]);
		assert.equal(DspHelper.rampSignal(new AudioMultiVector(2, 10), 5, 6, 1234, 100), 1234);
	});

	it("finds a peak between samples with a parabolic fit", () => {
		for (const fsMult of [1, 2, 4, 6]) {
			const data = Int16Array.of(0, 100, 200, 100, 0, 0);
			const peakIndex = [0];
			const peakValue = new Int16Array(1);
			DspHelper.peakDetection(data, 6, 1, fsMult, peakIndex, peakValue);
			assert.deepEqual([peakIndex[0], peakValue[0]], [2 * 2 * fsMult, 200]);
		}
		const fit = DspHelper.parabolicFit(Int16Array.of(100, 200, 180), 1, 2);
		assert.ok(fit.peakIndex > 4);
		assert.ok(fit.peakValue >= 200);
	});

	it("zeroes around each peak but the last", () => {
		const data = Int16Array.of(0, 1, 50, 1, 0, 0, 2, 90, 2, 0, 0);
		const peakIndex = [0, 0];
		const peakValue = new Int16Array(2);
		DspHelper.peakDetection(data, data.length, 2, 1, peakIndex, peakValue);
		assert.deepEqual([...peakValue], [90, 50]);
		assert.deepEqual([...data], [0, 1, 50, 1, 0, 0, 0, 0, 0, 0, 0]);
	});

	it("rounds the absolute 44.1 kHz lag after interpolating the correlation peak", () => {
		const fsMult = 44100 / 8000;
		const data = new Int16Array(14);
		data.set([184, 200, 184], 9);
		const peak = [0];
		const value = [0];
		DspHelper.peakDetection(data, data.length, 1, fsMult, peak, value, 10);
		assert.deepEqual([peak[0], value[0]], [221, 200]); // 20 samples at 4 kHz = 220.5 native samples.

		// y = 200 - 16(x - 1/4)^2 has its vertex at 20.25 analysis samples.
		data.set([175, 199, 191], 9);
		DspHelper.peakDetection(data, data.length, 1, fsMult, peak, value, 10);
		assert.deepEqual([peak[0], value[0]], [223, 200]);
	});

	it("finds the lag with the least distortion, looking back before the signal", () => {
		const period = 7;
		const history = Int16Array.from({ length: 60 }, (_, i) => ((i % period) - 3) * 1000);
		const { bestIndex, distortionValue } = DspHelper.minDistortion(history.subarray(30), 2, 20, 20);
		assert.equal(bestIndex, period);
		assert.equal(distortionValue, 0);
	});

	it("cross-fades, mutes and unmutes", () => {
		const ones = new Int16Array(4).fill(16384);
		const zeros = new Int16Array(4);
		const output = new Int16Array(4);
		assert.equal(DspHelper.crossFade(ones, zeros, 4, 16384, 4096, output), 0);
		assert.deepEqual([...output], [16384, 12288, 8192, 4096]);

		const signal = new Int16Array(3).fill(16384);
		DspHelper.muteSignal(signal, 1 << 19, 3);
		assert.deepEqual([...signal], [16384, 8192, 0]);

		assert.equal(DspHelper.unmuteSignal(ones, 0, -1, 0, output), -1);
		assert.equal(DspHelper.unmuteSignal(ones, 4, 0, 1 << 19, output), 16384);
		assert.deepEqual([...output], [0, 8192, 16384, 16384]);
	});

	it("downsamples to 4 kHz, or says the input is too short", () => {
		for (const [rate, factor, length] of [
			[8000, 2, 3],
			[16000, 4, 5],
			[32000, 8, 7],
			[48000, 12, 7],
		] as const) {
			const outputLength = 10;
			const needed = factor * (outputLength - 1) + 1 + length - 1;
			const input = new Int16Array(needed).fill(1000);
			const output = new Int16Array(outputLength);
			assert.equal(DspHelper.downsampleTo4kHz(input, needed, outputLength, rate, false, output), 0);
			for (const sample of output) {
				assert.ok(Math.abs(sample - 1000) <= 5, `${rate} Hz gives ${sample}`);
			}
			assert.equal(DspHelper.downsampleTo4kHz(input, needed - 1, outputLength, rate, false, output), -1);
		}
		assert.equal(DspHelper.downsampleTo4kHz(new Int16Array(100), 100, 1, 22050, false, new Int16Array(1)), -1);
	});

	it("preserves DC at all 40 analysis phases, including both ends of a 44.1 kHz frame", () => {
		const input = new Int16Array(441).fill(-32768);
		const output = new Int16Array(40);
		assert.equal(DspHelper.downsampleTo4kHz(input, input.length, 40, 44100, true, output), 0);
		assert.deepEqual(output, new Int16Array(40).fill(-32768));
		// The final output is centered at native sample 429.975.
		assert.equal(DspHelper.downsampleTo4kHz(input, 430, 40, 44100, false, output), 0);
		assert.equal(DspHelper.downsampleTo4kHz(input, 429, 40, 44100, false, output), -1);
	});

	it("samples a 44.1 kHz tone at rational positions and rejects a tone that would alias into it", () => {
		const firstCenter = 100 + 7 / 40;
		const input = Int16Array.from({ length: 2300 }, (_, i) =>
			Math.round(8000 * Math.sin((2 * Math.PI * 700 * i) / 44100) + 12000 * Math.sin((2 * Math.PI * 3300 * i) / 44100)),
		);
		const output = new Int16Array(190);
		assert.equal(downsample44100To4kHz(input, input.length, output, output.length, firstCenter), 0);
		for (const [i, sample] of output.entries()) {
			const time = firstCenter / 44100 + i / 4000;
			const expected = 8000 * Math.sin(2 * Math.PI * 700 * time);
			assert.ok(Math.abs(sample - expected) < 8, `sample ${i}: expected ${expected}, got ${sample}`);
		}
	});
});

describe("CrossCorrelationWithAutoShift", () => {
	it("shifts just enough not to overflow", () => {
		const full = new Int16Array(512).fill(-32768);
		const correlation = new Int32Array(3);
		// 512 products of 2^30 require a nine-bit shift to fit in int32.
		assert.equal(crossCorrelationWithAutoShift(full, full, 512, 3, 0, correlation), 9);
		assert.deepEqual([...correlation], [2 ** 30, 2 ** 30, 2 ** 30]);
		const quiet = new Int16Array(10).fill(3);
		assert.equal(crossCorrelationWithAutoShift(quiet, quiet, 10, 1, 1, correlation), 0);
		assert.equal(correlation[0], 90);
	});
});
