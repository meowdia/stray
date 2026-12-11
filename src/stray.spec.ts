// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Decoder, Stray } from "./index.ts";

const RATE = 48000;
const BLOCK = 480;
const FRAME = 960;
const DURATION = 20_000;
const EPOCH = 1_700_000_000_000_000;

// Values on the 16-bit PCM grid round-trip exactly.
function noise(index: number) {
	let seed = Math.imul(index + 1, 2654435761);
	return Float32Array.from({ length: FRAME }, () => {
		seed = Math.imul(seed, 1664525) + 1013904223;
		return (seed >> 16) / 32768;
	});
}

const decoder: Decoder<Float32Array> = { decode: (pcm) => [pcm] };

function playerWith(codec = decoder) {
	return new Stray({ decoder: codec, sampleRate: RATE, timeStretching: false });
}

function pushFrames(player: Stray<Float32Array>, count: number, origin = 0) {
	for (let i = 0; i < count; i++) {
		player.push(noise(i), origin + i * DURATION);
	}
}

function pullSamples<P>(player: Stray<P>, samples: number, blockSize = BLOCK) {
	const audio = new Float32Array(samples).fill(Number.NaN);
	for (let start = 0; start < samples; start += blockSize) {
		assert.equal(player.pull([audio.subarray(start, start + blockSize)]), true);
	}
	return audio;
}

function findSamples(audio: Float32Array, expected: Float32Array) {
	const first = expected[0];
	assert.ok(first !== undefined);
	for (let i = audio.indexOf(first); i >= 0; i = audio.indexOf(first, i + 1)) {
		if (expected.every((sample, j) => audio[i + j] === sample)) {
			return i;
		}
	}
	return -1;
}

function assertFrames(audio: Float32Array, first: number, count: number) {
	const offset = findSamples(audio, noise(first));
	assert.ok(offset >= 0, `frame ${first} missing from output`);
	for (let i = 1; i < count; i++) {
		const start = offset + i * FRAME;
		assert.ok(
			noise(first + i).every((sample, j) => audio[start + j] === sample),
			`expected frame ${first + i}`,
		);
	}
	return offset;
}

// The 30-sample lookahead at 48 kHz leaves the last frame partially buffered.
function readCleanBurst(player: Stray<Float32Array>, count: number) {
	const audio = pullSamples(player, count * FRAME);
	assert.equal(player.stats.concealedSamples, 0);
	assert.equal(player.operation, "normal");
	const start = findSamples(audio, noise(0));
	assert.ok(start >= 0, "first frame missing from burst");
	assertFrames(audio, 0, count - 1);
	const last = start + (count - 1) * FRAME;
	assert.ok(
		noise(count - 1)
			.subarray(0, audio.length - last)
			.every((sample, j) => audio[last + j] === sample),
		`expected frame ${count - 1}`,
	);
	return audio;
}

function pushWithLoss(player: Stray<Float32Array>, redundancy = 0) {
	const next = noise(3);
	player.push(noise(0), 0);
	player.push(noise(1), DURATION);
	player.push(next, 3 * DURATION, { redundancy });
	for (let i = 4; i < 16; i++) {
		player.push(noise(i), i * DURATION);
	}
	return next;
}

describe("Stray", () => {
	it("fills the output with silence before the first packet", () => {
		const player = playerWith();
		const left = new Float32Array(128).fill(1);
		const right = new Float32Array(128).fill(-1);
		assert.equal(player.pull([left, right]), false);
		assert.deepEqual(left, new Float32Array(128));
		assert.deepEqual(right, left);
		assert.doesNotThrow(() => player.pull([]));
		assert.equal(player.playoutTimestamp, undefined);
		assert.equal(player.operation, undefined);
	});

	it("plays consecutive packets in order with normal operation", () => {
		const player = playerWith();
		pushFrames(player, 12);
		readCleanBurst(player, 12);
	});

	it("plays identical samples in 128-sample and 480-sample pulls", () => {
		const render = (blockSize: number) => {
			const player = new Stray({ decoder, sampleRate: RATE });
			pushFrames(player, 12);
			return pullSamples(player, 12 * FRAME, blockSize);
		};
		const large = render(480);
		assert.ok(findSamples(large, noise(0).subarray(0, 128)) >= 0);
		assert.deepEqual(render(128), large);
	});

	it("expands through a loss and resumes playing later packets", () => {
		const player = playerWith();
		pushWithLoss(player);
		const audio = new Float32Array(12 * FRAME);
		let expanded = false;
		for (let i = 0; i < audio.length; i += BLOCK) {
			audio.set(pullSamples(player, BLOCK), i);
			expanded ||= player.operation === "expand";
		}
		assert.ok(expanded);
		assert.ok(player.stats.concealedSamples > 0);
		assert.ok(audio.every(Number.isFinite));
		// The transition out of concealment may blend the first returning packet.
		assertFrames(audio, 5, 3);
	});

	it("plays the recovered frame between its neighbors", () => {
		const calls: [Float32Array, number][] = [];
		const player = playerWith({
			...decoder,
			recover: (pcm, back) => {
				calls.push([pcm, back]);
				return [noise(2)];
			},
		});
		const next = pushWithLoss(player, 1);
		const audio = pullSamples(player, 12 * FRAME);
		assert.ok(calls.some(([pcm, back]) => pcm === next && back === 1));
		assertFrames(audio, 0, 6);
		assert.equal(player.stats.concealedSamples, 0);
	});

	it("keeps every packet in a burst advertising 50 frames of redundancy", () => {
		let calls = 0;
		const player = playerWith({
			...decoder,
			recover: () => {
				calls++;
				return undefined;
			},
		});
		for (let i = 0; i < 32; i++) {
			player.push(noise(i), i * DURATION, { redundancy: 50 });
		}
		readCleanBurst(player, 32);
		assert.equal(calls, 0);
		assert.equal(player.stats.packetsDiscarded, 0);
	});

	it("conceals a missing frame when recovery returns nothing", () => {
		let calls = 0;
		const player = playerWith({
			...decoder,
			recover: () => {
				calls++;
				return undefined;
			},
		});
		pushWithLoss(player, 1);
		const audio = pullSamples(player, 12 * FRAME);
		assert.ok(calls > 0);
		assert.ok(player.stats.concealedSamples > 0);
		assertFrames(audio, 5, 3);
	});

	it("conceals a frame that fails to decode", () => {
		const broken = noise(2);
		const player = playerWith({ decode: (pcm) => (pcm === broken ? undefined : [pcm]) });
		for (let i = 0; i < 16; i++) {
			player.push(i === 2 ? broken : noise(i), i * DURATION);
		}
		const audio = pullSamples(player, 12 * FRAME);
		assert.ok(player.stats.concealedSamples > 0);
		assert.equal(findSamples(audio, broken), -1);
		assertFrames(audio, 5, 3);
	});

	it("plays the codec's concealment in the missing frame's slot", () => {
		const marker = 0.75;
		let calls = 0;
		const player = playerWith({
			...decoder,
			conceal: (samples) => {
				calls++;
				return [new Float32Array(samples).fill(marker)];
			},
		});
		pushWithLoss(player);
		const audio = pullSamples(player, 12 * FRAME);
		const gap = assertFrames(audio, 0, 2) + 2 * FRAME;
		assert.ok(calls > 0);
		assert.ok(findSamples(audio.subarray(gap, gap + FRAME), new Float32Array(128).fill(marker)) >= 0);
		assertFrames(audio, 5, 3);
	});

	it("plays swapped packets in order and ignores a duplicate", () => {
		const player = playerWith();
		for (const i of [0, 2, 1, 1, 3, 4, 5]) {
			player.push(noise(i), i * DURATION);
		}
		const audio = readCleanBurst(player, 6);
		const first = findSamples(audio, noise(1));
		assert.equal(findSamples(audio.subarray(first + FRAME), noise(1)), -1);
	});

	it("reports increasing playout timestamps on the sender's timeline", () => {
		const render = (origin: number) => {
			const player = playerWith();
			pushFrames(player, 12, origin);
			const first = pullSamples(player, BLOCK);
			const before = player.playoutTimestamp;
			assert.ok(before !== undefined && Math.abs(before - origin) < 1_000_000);
			const rest = pullSamples(player, FRAME * 8);
			const after = player.playoutTimestamp;
			assert.ok(after !== undefined && after > before && Math.abs(after - origin) < 1_000_000);
			const audio = new Float32Array(first.length + rest.length);
			audio.set(first);
			audio.set(rest, first.length);
			assertFrames(audio, 0, 4);
			return audio;
		};
		assert.deepEqual(render(EPOCH), render(0));
	});

	it("plays 1024-sample frames at 44.1 kHz on the sender's sample clock", () => {
		const rate = 44100;
		const frameSize = 1024;
		const duration = (frameSize * 1_000_000) / rate;
		const pcm = Float32Array.from({ length: 64 * frameSize }, (_, i) => (Math.imul(i + 1, 2654435761) >> 16) / 32768);
		const player = new Stray({ decoder, sampleRate: rate, timeStretching: false });
		for (let i = 0; i < pcm.length; i += frameSize) {
			const timestamp = EPOCH + Math.round((i * 1_000_000) / rate);
			player.push(pcm.subarray(i, i + frameSize), timestamp, i === 0 ? { duration } : undefined);
		}

		const overlap = 28;
		const output = pullSamples(player, pcm.length - frameSize, 128);
		assert.deepEqual(output.subarray(0, overlap), new Float32Array(overlap));
		assert.deepEqual(output.subarray(overlap), pcm.subarray(0, output.length - overlap));
		const expectedTime = EPOCH + ((output.length - overlap) * 1_000_000) / rate;
		assert.ok(player.playoutTimestamp !== undefined && Math.abs(player.playoutTimestamp - expectedTime) <= 1);
		assert.equal(player.stats.concealedSamples, 0);
	});

	it("snaps drifting timestamps to consecutive 20 ms frames", () => {
		let now = 0;
		const player = new Stray({ decoder, sampleRate: RATE, clock: () => now, timeStretching: false });
		const audio = new Float32Array(100 * FRAME);
		for (let i = 0; i < 100; i++) {
			now = i * 20;
			player.push(noise(i), i * 20001, { duration: DURATION });
			audio.set(pullSamples(player, BLOCK), i * FRAME);
			now += 10;
			audio.set(pullSamples(player, BLOCK), i * FRAME + BLOCK);
		}
		assertFrames(audio, 0, 95);
		assert.equal(player.stats.concealedSamples, 0);
	});

	it("plays 5 ms packets with alternating native lengths after reordering and redundant recovery", () => {
		const rate = 44100;
		const packets = 100;
		const boundary = (n: number) => Math.round((n * rate * 5) / 1000);
		const pcm = Float32Array.from(
			{ length: boundary(packets) },
			(_, i) => (Math.imul(i + 1, 2654435761) >> 16) / 32768,
		);
		const packet = (n: number) => pcm.subarray(boundary(n), boundary(n + 1));
		const recovered: number[] = [];
		const player = new Stray({
			decoder: {
				decode: (n: number) => [packet(n)],
				recover: (n: number, back: number) => {
					recovered.push(n - back);
					return [packet(n - back)];
				},
			},
			sampleRate: rate,
			timeStretching: false,
		});
		const push = (n: number) => {
			const options = n === 0 ? { duration: 5000 } : { redundancy: n === 13 ? 10 : 0 };
			player.push(n, EPOCH + n * 5000, options);
		};
		for (let n = 0; n < packets; ++n) {
			if (n === 8) {
				push(n + 1);
				push(n);
				n++;
			} else if (n !== 11 && n !== 12) {
				push(n);
			}
		}
		const output = pullSamples(player, boundary(packets - 2), 128);
		assert.deepEqual(output.subarray(28), pcm.subarray(0, output.length - 28));
		assert.deepEqual(recovered, [11, 12]);
		assert.equal(player.stats.concealedSamples, 0);
		assert.equal(player.stats.packetsDiscarded, 0);
		assert.equal(player.playoutTimestamp, EPOCH + ((output.length - 28) * 1_000_000) / rate);
	});

	it("batches 1 ms packets using the distance between rounded sample boundaries", () => {
		const rate = 44100;
		const samplesPerMs = rate / 1000;
		const pcm = Float32Array.from({ length: 4410 }, (_, i) => (i + 1) / 32768);
		const player = new Stray({ decoder, sampleRate: rate, timeStretching: false });
		for (let ms = 0; ms < 100; ms++) {
			const start = Math.round(ms * samplesPerMs);
			const end = Math.round((ms + 1) * samplesPerMs);
			player.push(pcm.subarray(start, end), EPOCH + ms * 1000, { duration: 1000 });
		}
		const output = pullSamples(player, pcm.length, 128);
		assert.deepEqual(output.subarray(28), pcm.subarray(0, output.length - 28));
		assert.equal(player.stats.concealedSamples, 0);
	});

	it("follows reordered native frame boundaries across duration changes at 44.1 kHz", () => {
		const rate = 44100;
		const lengths = [221, 1024, 220, 441, 1024, 221, 220, 441];
		const starts = [0];
		for (const length of lengths) {
			starts.push((starts.at(-1) ?? 0) + length);
		}
		const pcm = Float32Array.from({ length: starts.at(-1) ?? 0 }, (_, i) => (i + 1) / 32768);
		const player = new Stray({ decoder, sampleRate: rate, timeStretching: false });
		for (const n of [0, 2, 1, 4, 3, 5, 7, 6]) {
			const start = starts[n] ?? 0;
			const end = starts[n + 1] ?? 0;
			const timestamp = EPOCH + Math.round((start * 1_000_000) / rate);
			player.push(pcm.subarray(start, end), timestamp, { duration: Math.floor(((end - start) * 1_000_000) / rate) });
		}
		const output = pullSamples(player, 441 * 8, 128);
		assert.deepEqual(output.subarray(28), pcm.subarray(0, output.length - 28));
		assert.equal(player.stats.concealedSamples, 0);
	});

	it("resumes after two seconds without packets or DTX", () => {
		let now = 0;
		const player = new Stray({ decoder, sampleRate: RATE, clock: () => now });
		const audio = new Float32Array(4 * RATE);
		for (; now < 4000; now += 10) {
			if (now % 20 === 0 && (now < 1000 || now >= 3000)) {
				player.push(noise(now / 20), now * 1000);
			}
			audio.set(pullSamples(player, BLOCK), (now / 10) * BLOCK);
		}
		const resumed = audio.subarray(3 * RATE);
		let heard = false;
		for (let i = 150; i < 200 && !heard; i++) {
			heard = findSamples(resumed, noise(i).subarray(BLOCK, BLOCK + 128)) >= 0;
		}
		assert.ok(heard, "expected audio from the resumed stream");
	});

	it("decodes DTX packets and requests comfort noise while the sender is quiet", () => {
		const dtx = noise(1);
		let decoded = false;
		let generated = 0;
		const player = playerWith({
			decode: (pcm) => {
				decoded ||= pcm === dtx;
				return [pcm];
			},
			comfortNoise: (samples) => {
				generated++;
				return [new Float32Array(samples).fill(0.125)];
			},
		});
		player.push(noise(0), 0);
		player.push(dtx, DURATION, { dtx: true });
		let heardNoise = false;
		for (let i = 0; i < 50; i++) {
			pullSamples(player, BLOCK);
			heardNoise ||= player.operation === "comfortNoise";
		}
		assert.ok(decoded);
		assert.ok(generated > 0);
		assert.ok(heardNoise);
	});

	it("keeps stereo channels aligned and distinct", () => {
		const player = new Stray({
			sampleRate: RATE,
			channels: 2,
			timeStretching: false,
			decoder: { decode: (pcm: Float32Array) => [pcm, pcm.map((s) => (s >= 0 ? -0.5 : 0.5))] },
		});
		pushFrames(player, 8);
		const left = new Float32Array(8 * FRAME);
		const right = new Float32Array(left.length);
		assert.equal(player.pull([left, right]), true);
		const start = assertFrames(left, 0, 4);
		left.subarray(start, start + 4 * FRAME).forEach((sample, i) => {
			assert.equal(right[start + i], sample >= 0 ? -0.5 : 0.5);
		});
	});

	it("copies mono audio to both output channels", () => {
		const player = playerWith();
		pushFrames(player, 8);
		const left = new Float32Array(8 * FRAME).fill(Number.NaN);
		const right = new Float32Array(left.length).fill(1);
		assert.equal(player.pull([left, right]), true);
		assertFrames(left, 0, 4);
		assert.deepEqual(right, left);
	});

	it("builds up a 200 ms minimum delay by playing slower", () => {
		const tone = (index: number) =>
			Float32Array.from({ length: FRAME }, (_, i) => {
				const t = (index * FRAME + i) / RATE;
				return Math.round(8000 * Math.sin(2 * Math.PI * 160 * t) + 4000 * Math.sin(2 * Math.PI * 320 * t)) / 32768;
			});
		const lag = (minimumDelay: number) => {
			let now = 0;
			let newest = 0;
			const player = new Stray({ decoder, sampleRate: RATE, minimumDelay, clock: () => now });
			for (; now < 4000; now += 10) {
				if (now % 20 === 0) {
					newest = now * 1000;
					player.push(tone(now / 20), newest);
				}
				pullSamples(player, BLOCK);
			}
			assert.ok(player.targetDelay >= minimumDelay);
			const playout = player.playoutTimestamp;
			assert.ok(playout !== undefined);
			return (newest + DURATION - playout) / 1000;
		};
		const baseline = lag(0);
		const delayed = lag(200);
		assert.ok(baseline < 80, `playout was ${baseline} ms behind without a minimum`);
		assert.ok(delayed >= 150, `playout was ${delayed} ms behind with a 200 ms minimum`);
	});

	it("rejects unsupported sample rates, channels and delays", () => {
		assert.throws(() => new Stray({ decoder, sampleRate: 22050 }), RangeError);
		for (const options of [{ channels: 0 }, { minimumDelay: -1 }, { minimumDelay: 20000 }, { maximumDelay: -1 }]) {
			assert.throws(() => new Stray({ decoder, sampleRate: RATE, ...options }), RangeError);
		}
		const player = playerWith();
		for (const delay of [-1, 20000]) {
			assert.throws(() => {
				player.minimumDelay = delay;
			}, RangeError);
		}
		assert.throws(() => {
			player.maximumDelay = -1;
		}, RangeError);
	});

	it("rejects output channels with different lengths", () => {
		const player = playerWith();
		pushFrames(player, 1);
		assert.throws(() => player.pull([new Float32Array(128), new Float32Array(127)]), RangeError);
	});

	it("rejects a decoded frame with the wrong channel count during pull", () => {
		const player = playerWith({ decode: (pcm) => [pcm, pcm] });
		pushFrames(player, 1);
		assert.throws(() => player.pull([new Float32Array(RATE)]), RangeError);
	});

	it("resets the decoder, buffered audio and timestamp origin", () => {
		let resets = 0;
		const player = playerWith({
			...decoder,
			reset: () => {
				resets++;
			},
		});
		pushFrames(player, 8, EPOCH);
		pullSamples(player, 128);
		const before = resets;
		player.reset();
		assert.ok(resets > before);
		const block = new Float32Array(128).fill(-1);
		assert.equal(player.pull([block]), false);
		assert.deepEqual(block, new Float32Array(128));
		assert.equal(player.playoutTimestamp, undefined);
		for (let i = 0; i < 8; i++) {
			player.push(noise(100 + i), i * DURATION);
		}
		const audio = pullSamples(player, 8 * FRAME);
		assertFrames(audio, 100, 4);
		assert.equal(findSamples(audio, noise(1)), -1);
	});

	it("raises the target delay when arrivals jitter by up to 60 ms", () => {
		const target = (jitter: boolean) => {
			let now = 0;
			const player = new Stray({ decoder, sampleRate: RATE, clock: () => now });
			const arrivals = Array.from({ length: 500 }, (_, i) => {
				const offset = 60 - Math.abs(((i * 10) % 120) - 60);
				return i * 20 + (jitter ? offset : 0);
			});
			const block = new Float32Array(BLOCK);
			let next = 0;
			for (; now < 10100; now += 10) {
				while (arrivals[next] === now) {
					player.push(noise(next), next * DURATION);
					next++;
				}
				player.pull([block]);
			}
			assert.equal(next, arrivals.length);
			return player.targetDelay;
		};
		const steady = target(false);
		const jittery = target(true);
		assert.ok(jittery > steady, `target delay was ${steady} ms on time and ${jittery} ms with jitter`);
	});
});
