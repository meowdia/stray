// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/time_stretch_unittest.cc.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Accelerate } from "./accelerate.ts";
import { AudioMultiVector } from "./audio-multi-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import type { AccelerateFactory, PreemptiveExpandFactory } from "./neteq.ts";
import { PreemptiveExpand } from "./preemptive-expand.ts";
import type { StretchResult, StretchReturnCode } from "./time-stretch.ts";

const NUM_CHANNELS = 1;

describe("TimeStretch", () => {
	it("CreateAndDestroy", () => {
		const sampleRate = 8000;
		const overlapSamples = (5 * sampleRate) / 8000;
		const bgn = new BackgroundNoise(NUM_CHANNELS);
		new Accelerate(sampleRate, NUM_CHANNELS, bgn);
		new PreemptiveExpand(sampleRate, NUM_CHANNELS, bgn, overlapSamples);
	});

	it("CreateUsingFactory", () => {
		const sampleRate = 8000;
		const overlapSamples = (5 * sampleRate) / 8000;
		const bgn = new BackgroundNoise(NUM_CHANNELS);

		const accelerateFactory: AccelerateFactory = (fsHz, numChannels, backgroundNoise) =>
			new Accelerate(fsHz, numChannels, backgroundNoise);
		const accelerate = accelerateFactory(sampleRate, NUM_CHANNELS, bgn);
		assert.ok(accelerate instanceof Accelerate);

		const preemptiveExpandFactory: PreemptiveExpandFactory = (fsHz, numChannels, backgroundNoise, overlap) =>
			new PreemptiveExpand(fsHz, numChannels, backgroundNoise, overlap);
		const preemptiveExpand = preemptiveExpandFactory(sampleRate, NUM_CHANNELS, bgn, overlapSamples);
		assert.ok(preemptiveExpand instanceof PreemptiveExpand);
	});
});

const { WEBRTC_RESOURCES: resources } = process.env;
const testFile = resources === undefined ? undefined : join(resources, "audio_coding", "testfile32kHz.pcm");
const testFileSkip =
	testFile !== undefined && existsSync(testFile)
		? false
		: "needs WEBRTC_RESOURCES, a libwebrtc resources directory with audio_coding/testfile32kHz.pcm";

describe("TimeStretchTest", { skip: testFileSkip }, () => {
	const sampleRateHz = 32000;
	const blockSize = (30 * sampleRateHz) / 1000;

	function testAccelerate(loops: number, fastMode: boolean) {
		const bytes = readFileSync(testFile ?? "");
		const file = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
		let position = 0;
		const next30Ms = () => {
			const audio = new Int16Array(blockSize);
			for (let i = 0; i < blockSize; i++) {
				audio[i] = file[position] ?? 0;
				position = (position + 1) % file.length;
			}
			return audio;
		};

		const backgroundNoise = new BackgroundNoise(NUM_CHANNELS);
		const accelerate = new Accelerate(sampleRateHz, NUM_CHANNELS, backgroundNoise);
		const returnStats = new Map<StretchReturnCode, number>();
		let totalLengthChange = 0;
		for (let i = 0; i < loops; ++i) {
			const output = new AudioMultiVector(NUM_CHANNELS);
			const { returnCode, lengthChange } = accelerate.process(next30Ms(), blockSize, fastMode, output);
			assert.notEqual(returnCode, "error", "Process returned an error");
			returnStats.set(returnCode, (returnStats.get(returnCode) ?? 0) + 1);
			totalLengthChange += lengthChange;
		}
		return { totalLengthChange, returnStats };
	}

	it("Accelerate", () => {
		const { totalLengthChange, returnStats } = testAccelerate(100, false);
		assert.equal(totalLengthChange, 15268);
		assert.equal(returnStats.get("success"), 9);
		assert.equal(returnStats.get("successLowEnergy"), 58);
		assert.equal(returnStats.get("noStretch"), 33);
	});

	it("AccelerateFastMode", () => {
		const { totalLengthChange, returnStats } = testAccelerate(100, true);
		assert.equal(totalLengthChange, 21400);
		assert.equal(returnStats.get("success"), 31);
		assert.equal(returnStats.get("successLowEnergy"), 58);
		assert.equal(returnStats.get("noStretch"), 11);
	});
});

function parab(p: number) {
	const half = p & 0x7fff;
	const y = (half * (32767 - half)) >> 13;
	return p & 0x8000 ? -y : y;
}

function tone(samples: number, period: number, amplitude: number) {
	const increment = Math.floor(2 ** 32 / period);
	return Int16Array.from({ length: samples }, (_, i) => (parab((i * increment) >>> 16) * amplitude) >> 15);
}

const interleaved = (output: AudioMultiVector) => {
	const samples = new Int16Array(output.size * output.channels);
	output.readInterleaved(output.size, samples);
	return samples;
};

it("stretches native 44.1 kHz stereo in whole pitch periods", () => {
	const frames = 1323;
	const period = 331;
	const left = tone(frames, period, 10000);
	const input = Int16Array.from({ length: frames * 2 }, (_, i) => {
		const sample = left[i >> 1] ?? 0;
		return (i & 1) === 0 ? sample : 2000 - sample;
	});
	for (const mode of ["accelerate", "fastAccelerate", "preemptiveExpand"]) {
		const noise = new BackgroundNoise(2);
		const output = new AudioMultiVector(2);
		const result =
			mode === "preemptiveExpand"
				? new PreemptiveExpand(44100, 2, noise, 28).process(input, input.length, 0, output)
				: new Accelerate(44100, 2, noise).process(input, input.length, mode === "fastAccelerate", output);
		assert.equal(result.returnCode, "success");
		assert.ok(Math.abs(result.lengthChange - period) < 44100 / 4000 / 2);
		const periods = mode === "fastAccelerate" ? Math.trunc(661 / result.lengthChange) : 1;
		const change = periods * result.lengthChange;
		assert.equal(output.size, mode === "preemptiveExpand" ? frames + change : frames - change);
		assert.deepEqual(interleaved(output).slice(-2), input.slice(-2));
		for (let i = 0; i < output.size; i++) {
			assert.ok(Math.abs(output.channel(0).get(i) + output.channel(1).get(i) - 2000) <= 1);
		}
	}
});

describe("Accelerate", () => {
	it("copies input shorter than 30 ms less a sample, and reports an error", () => {
		for (const channels of [1, 2]) {
			const accelerate = new Accelerate(16000, channels, new BackgroundNoise(channels));
			const input = Int16Array.from({ length: 477 * channels }, (_, i) => i);
			const output = new AudioMultiVector(channels);
			assert.deepEqual(accelerate.process(input, input.length, false, output), {
				returnCode: "error",
				lengthChange: 0,
			});
			assert.deepEqual(interleaved(output), input);
		}
	});

	it("removes the pitch period of a steady tone", () => {
		const accelerate = new Accelerate(16000, 1, new BackgroundNoise(1));
		const output = new AudioMultiVector(1);
		const result = accelerate.process(tone(480, 100, 10000), 480, false, output);
		assert.equal(result.returnCode, "success");
		assert.ok(Math.abs(result.lengthChange - 100) <= 1, `${result.lengthChange}`);
		assert.equal(output.size, 480 - result.lengthChange);
	});

	it("reads only inputLength samples of the input", () => {
		const input = tone(600, 77, 12000);
		const results = [input.subarray(0, 480), input].map((buffer) => {
			const accelerate = new Accelerate(16000, 1, new BackgroundNoise(1));
			const output = new AudioMultiVector(1);
			return { result: accelerate.process(buffer, 480, false, output), output: interleaved(output) };
		});
		assert.deepEqual(results[1], results[0]);
	});

	it("in fast mode removes as many periods as fit in 15 ms, but reports one", () => {
		const accelerate = new Accelerate(8000, 1, new BackgroundNoise(1));
		const output = new AudioMultiVector(1);
		const result = accelerate.process(new Int16Array(240), 240, true, output);
		assert.deepEqual(result, { returnCode: "successLowEnergy", lengthChange: 20 });
		assert.equal(output.size, 120);
	});

	it("lets a subclass replace the hooks", () => {
		const calls: string[] = [];
		class Recording extends Accelerate {
			protected override setParametersForPassiveSpeech(len: number, peakIndex: number) {
				calls.push(`passive ${len} ${peakIndex}`);
				return { bestCorrelation: 0, peakIndex: 30 };
			}
			protected override checkCriteriaAndStretch(
				input: Int16Array,
				inputLength: number,
				peakIndex: number,
				bestCorrelation: number,
				activeSpeech: boolean,
				fastMode: boolean,
				output: AudioMultiVector,
			): StretchReturnCode {
				calls.push(`check ${inputLength} ${peakIndex} ${bestCorrelation} ${activeSpeech} ${fastMode}`);
				return super.checkCriteriaAndStretch(
					input,
					inputLength,
					peakIndex,
					bestCorrelation,
					activeSpeech,
					fastMode,
					output,
				);
			}
		}
		const accelerate = new Recording(8000, 1, new BackgroundNoise(1));
		const output = new AudioMultiVector(1);
		const result: StretchResult = accelerate.process(new Int16Array(240), 240, false, output);
		assert.deepEqual(calls, ["passive 240 20", "check 240 30 0 false false"]);
		assert.deepEqual(result, { returnCode: "successLowEnergy", lengthChange: 30 });
		assert.equal(output.size, 210);
	});
});

describe("PreemptiveExpand", () => {
	it("copies the input when the new data is no longer than the overlap", () => {
		const input = tone(240, 50, 10000);
		for (const [oldDataLength, returnCode] of [
			[235, "error"],
			[234, "noStretch"],
		] as const) {
			const preemptiveExpand = new PreemptiveExpand(8000, 1, new BackgroundNoise(1), 5);
			const output = new AudioMultiVector(1);
			assert.equal(preemptiveExpand.process(input, 240, oldDataLength, output).returnCode, returnCode);
			assert.deepEqual(interleaved(output), input);
		}
	});

	it("goes ahead with an overlap longer than the input, as upstream's unsigned check does", () => {
		const preemptiveExpand = new PreemptiveExpand(8000, 1, new BackgroundNoise(1), 1000);
		const output = new AudioMultiVector(1);
		const result = preemptiveExpand.process(new Int16Array(240), 240, 0, output);
		assert.deepEqual(result, { returnCode: "successLowEnergy", lengthChange: 20 });
		assert.equal(output.size, 260);
	});

	it("repeats a passive period no longer than the new data", () => {
		const preemptiveExpand = new PreemptiveExpand(8000, 1, new BackgroundNoise(1), 5);
		const output = new AudioMultiVector(1);
		const result = preemptiveExpand.process(new Int16Array(480), 480, 470, output);
		assert.deepEqual(result, { returnCode: "successLowEnergy", lengthChange: 10 });
		assert.equal(output.size, 490);
	});

	it("repeats the pitch period of a steady tone", () => {
		const preemptiveExpand = new PreemptiveExpand(32000, 1, new BackgroundNoise(1), 20);
		const output = new AudioMultiVector(1);
		const result = preemptiveExpand.process(tone(960, 300, 10000), 960, 0, output);
		assert.equal(result.returnCode, "success");
		assert.ok(Math.abs(result.lengthChange - 300) <= 2, `${result.lengthChange}`);
		assert.equal(output.size, 960 + result.lengthChange);
	});
});

function synth(rate: number, channels: number) {
	const samples = 3 * rate;
	const audio = new Int16Array(samples * channels);
	let lcg = 1;
	const noise = (amplitude: number) => {
		lcg = (Math.imul(lcg, 1664525) + 1013904223) >>> 0;
		return ((lcg >>> 16) % (2 * amplitude + 1)) - amplitude;
	};
	let phase = 0;
	const increment150 = Math.floor((150 * 2 ** 32) / rate);
	for (let i = 0; i < samples; i++) {
		let v: number;
		if (i < (3 * rate) / 4) {
			const hz = 100 + Math.floor((200 * i) / rate);
			phase = (phase + Math.floor((hz * 2 ** 32) / rate)) >>> 0;
			v = ((parab(phase >>> 16) * 8000) >> 15) + ((parab(((phase << 1) >>> 0) >>> 16) * 3000) >> 15);
		} else if (i < (5 * rate) / 4) {
			v = noise(40);
		} else if (i < (7 * rate) / 4) {
			v = noise(600);
		} else if (i < (9 * rate) / 4) {
			phase = (phase + increment150) >>> 0;
			v = ((parab(phase >>> 16) * 6000) >> 15) + noise(4000);
		} else {
			phase = (phase + increment150) >>> 0;
			v = ((parab(phase >>> 16) * 20000) >> 15) + noise(500);
		}
		for (let c = 0; c < channels; c++) {
			audio[i * channels + c] = c === 0 ? v : v >> 1;
		}
	}
	return audio;
}

describe("synthetic audio in 30 ms blocks", () => {
	// libwebrtc reference outputs for accelerate, fast accelerate and preemptive expand, in that order.
	// Each string records length change, success/low-energy/no-stretch counts, samples per channel and FNV-1a hash.
	const expected: [number, number, boolean, string[]][] = [
		[
			8000,
			1,
			false,
			["5510 50 33 17 18490 1671881130", "6959 67 33 0 14000 975246414", "5510 50 33 17 29510 3035327558"],
		],
		[
			8000,
			1,
			true,
			["4150 50 17 33 19850 3487302373", "5599 67 17 16 15475 3586984545", "4150 50 17 33 28150 2970990971"],
		],
		[
			16000,
			2,
			false,
			["10910 50 33 17 37090 1318026486", "13591 67 33 0 27928 4265695668", "10910 50 33 17 58910 157950313"],
		],
		[
			16000,
			2,
			true,
			["8072 50 16 34 39928 2979166510", "10753 67 16 17 31164 3291363006", "8072 50 16 34 56072 2852609910"],
		],
		[
			32000,
			1,
			false,
			["20970 50 33 17 75030 2779666655", "25898 67 33 0 56390 1781636092", "20970 50 33 17 116970 38642738"],
		],
		[
			32000,
			1,
			true,
			["16541 50 17 33 79459 881771340", "21469 67 17 16 62364 910932604", "16541 50 17 33 112541 926080966"],
		],
		[
			48000,
			2,
			false,
			["32523 50 33 17 111477 58782275", "40877 67 33 0 85058 2990333511", "32523 50 33 17 176523 3146817131"],
		],
		[
			48000,
			2,
			true,
			["26190 50 17 33 117810 1755021247", "34544 67 17 16 94321 1302596646", "26190 50 17 33 170190 26759037"],
		],
	];

	for (const [rate, channels, learnNoise, modes] of expected) {
		it(`matches upstream at ${rate} Hz, ${channels} channel${channels > 1 ? "s" : ""}, ${learnNoise ? "with" : "without"} a noise estimate`, () => {
			const audio = synth(rate, channels);
			const block = (30 * rate) / 1000;
			const blocks = Math.trunc(audio.length / channels / block);
			const bgn = new BackgroundNoise(channels);
			if (learnNoise) {
				const syncBuffer = new AudioMultiVector(channels);
				const start = ((3 * rate) / 4) * channels;
				syncBuffer.pushBackInterleaved(audio.subarray(start, start + 256 * channels));
				bgn.update(syncBuffer);
				assert.equal(bgn.initialized, true);
			}
			const actual = [0, 1, 2].map((mode) => {
				const accelerate = new Accelerate(rate, channels, bgn);
				const preemptiveExpand = new PreemptiveExpand(rate, channels, bgn, (5 * rate) / 8000);
				let total = 0;
				const stats = new Map<StretchReturnCode, number>();
				let hash = 2166136261;
				let samples = 0;
				for (let i = 0; i < blocks; i++) {
					const output = new AudioMultiVector(channels);
					const input = audio.subarray(i * block * channels);
					const result =
						mode < 2
							? accelerate.process(input, block * channels, mode === 1, output)
							: preemptiveExpand.process(input, block * channels, 0, output);
					total += result.lengthChange;
					stats.set(result.returnCode, (stats.get(result.returnCode) ?? 0) + 1);
					for (const s of interleaved(output)) {
						hash = Math.imul(hash ^ s, 16777619) >>> 0;
					}
					samples += output.size;
				}
				assert.equal(stats.get("error"), undefined);
				const count = (code: StretchReturnCode) => stats.get(code) ?? 0;
				return [total, count("success"), count("successLowEnergy"), count("noStretch"), samples, hash].join(" ");
			});
			assert.deepEqual(actual, modes);
		});
	}
});
