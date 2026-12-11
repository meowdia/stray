// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Accelerate } from "./accelerate.ts";
import type { AudioDecoder, EncodedAudioFrame, ParseResult } from "./audio-decoder.ts";
import type { AudioMultiVector } from "./audio-multi-vector.ts";
import { DecisionLogic } from "./decision-logic.ts";
import { Expand } from "./expand.ts";
import { createAudioFrame, NetEq, type NetEqOptions } from "./neteq.ts";
import type { Decision, NetEqOperation, NetEqStatus } from "./neteq-controller.ts";

const RATE = 16000;
const FRAME = 320;

interface Payload {
	samples: Int16Array;
	earlier?: Int16Array[];
}

class PcmDecoder implements AudioDecoder<Payload> {
	readonly sampleRateHz = RATE;
	readonly channels = 1;
	last = new Int16Array(0);
	plc = false;

	parsePayload(payload: Payload, timestamp: number): ParseResult[] {
		const frame = (samples: Int16Array): EncodedAudioFrame => ({
			duration: samples.length,
			isDtxPacket: false,
			decode: (out: Int16Array) => {
				out.set(samples);
				this.last = samples.slice();
				return { numDecodedSamples: samples.length, speechType: "speech" };
			},
		});
		const results = (payload.earlier ?? []).map((samples, k) => ({
			timestamp: (timestamp - (k + 1) * FRAME) >>> 0,
			priority: 1,
			frame: frame(samples),
		}));
		results.push({ timestamp, priority: 0, frame: frame(payload.samples) });
		return results;
	}

	generatePlc() {
		return this.plc && this.last.length ? this.last.map((s) => s >> 1) : undefined;
	}

	reset() {}
}

function speech(index: number) {
	const samples = new Int16Array(FRAME);
	for (let i = 0; i < FRAME; i++) {
		const t = index * FRAME + i;
		samples[i] = Math.round(
			6000 * Math.sin((2 * Math.PI * 150 * t) / RATE) + 2000 * Math.sin((2 * Math.PI * 450 * t) / RATE),
		);
	}
	return samples;
}

function run(
	options: NetEqOptions,
	{
		frames = 300,
		lost = new Set<number>(),
		redundancy = 0,
		plc = false,
		jitter = (_: number) => 0,
		onTick = (_tick: number, _neteq: NetEq<Payload>) => {},
	} = {},
) {
	const neteq = new NetEq<Payload>({ sampleRateHz: RATE, ...options });
	const decoder = new PcmDecoder();
	decoder.plc = plc;
	neteq.registerPayloadType(96, { sampleRateHz: RATE, create: () => decoder });
	const frame = createAudioFrame();
	const operations: NetEqOperation[] = [];
	const types: string[] = [];
	const out: Int16Array[] = [];
	const arrivals = Array.from({ length: frames }, (_, n) => ({ n, at: n * 20 + jitter(n) })).sort(
		(a, b) => a.at - b.at,
	);
	const arrivalsIterator = arrivals.values();
	let next = arrivalsIterator.next();
	for (let now = 0; now < frames * 20 + 200; now += 10) {
		onTick(now / 10, neteq);
		while (!next.done && next.value.at <= now) {
			const { n } = next.value;
			next = arrivalsIterator.next();
			if (lost.has(n)) {
				continue;
			}
			const earlier = Array.from({ length: Math.min(redundancy, n) }, (_, k) => speech(n - k - 1));
			const payload: Payload = { samples: speech(n), earlier };
			assert.equal(neteq.insertPacket({ payloadType: 96, sequenceNumber: n, timestamp: 1000 + n * FRAME }, payload), 0);
		}
		assert.equal(neteq.getAudio(frame), 0);
		operations.push(neteq.lastOperation);
		types.push(frame.speechType);
		out.push(frame.data.slice(0, frame.samplesPerChannel));
	}
	const during = operations.slice(0, frames * 2);
	return { neteq, operations, during, types: types.slice(0, frames * 2), out };
}

const STRETCHING = {
	frames: 400,
	onTick: (tick: number, neteq: NetEq<Payload>) => {
		if (tick === 0) {
			neteq.setMinimumDelay(300);
		} else if (tick === 300) {
			neteq.setMinimumDelay(0);
		}
	},
};

describe("NetEq", () => {
	it("plays a clean stream without concealment", () => {
		const { during, types } = run({});
		assert.ok(!during.includes("expand") && !during.includes("merge"));
		assert.ok(types.every((type) => type === "normalSpeech"));
		assert.ok(during.filter((op) => op === "normal").length > 0.95 * during.length);
	});

	it("conceals a lost packet and merges back", () => {
		const { operations, types } = run({}, { lost: new Set([100, 101]) });
		assert.ok(operations.includes("expand"));
		assert.ok(operations.includes("merge"));
		assert.ok(types.includes("plc"));
	});

	it("uses the codec's own concealment when it has one", () => {
		const { types } = run({}, { lost: new Set([100]), plc: true });
		assert.ok(types.includes("codecPlc"));
		assert.ok(!types.includes("plc"));
	});

	it("plays FEC in place of a lost packet", () => {
		const { neteq, during } = run({ minDelayMs: 60 }, { lost: new Set([100]), redundancy: 1 });
		assert.ok(!during.includes("expand"));
		assert.ok(neteq.lifetimeStatistics.fecPacketsReceived > 0);
	});

	it("plays faster and slower to follow the network", () => {
		const { operations } = run({}, STRETCHING);
		assert.ok(operations.includes("preemptiveExpand"));
		assert.ok(operations.some((op) => op === "accelerate" || op === "fastAccelerate"));
	});

	it("takes a controller of its own", () => {
		let decisions = 0;
		class NoStretch extends DecisionLogic {
			override getDecision(status: NetEqStatus): Decision {
				decisions++;
				const decision = super.getDecision(status);
				return ["accelerate", "fastAccelerate", "preemptiveExpand"].includes(decision.operation)
					? { ...decision, operation: "normal" }
					: decision;
			}
		}
		const { operations } = run({ controller: (config) => new NoStretch(config) }, STRETCHING);
		assert.ok(decisions > 0);
		assert.ok(!operations.some((op) => op === "accelerate" || op === "fastAccelerate" || op === "preemptiveExpand"));
	});

	it("takes concealment of its own", () => {
		class Silence extends Expand {
			override process(output: AudioMultiVector) {
				output.zeros(this.overlapLength * 4);
				return 0;
			}
		}
		const { operations, out } = run(
			{
				expand: (...args) => new Silence(...args),
			},
			{ lost: new Set([100, 101, 102, 103, 104]) },
		);
		const at = operations.indexOf("expand");
		assert.ok(at > 0);
		assert.ok(out.slice(at + 2, at + 6).some((block) => block.every((s) => s === 0)));
	});

	it("takes stretching of its own", () => {
		let calls = 0;
		class Counting extends Accelerate {
			override process(input: Int16Array, length: number, fast: boolean, output: AudioMultiVector) {
				calls++;
				return super.process(input, length, fast, output);
			}
		}
		run({ accelerate: (...args) => new Counting(...args) }, STRETCHING);
		assert.ok(calls > 0);
	});

	it("takes the delay manager's settings and a clock", () => {
		let reads = 0;
		const { neteq } = run({
			delayManager: { quantile: 0.5 },
			clock: {
				now: () => {
					reads++;
					return 0;
				},
			},
		});
		assert.ok(reads > 0);
		assert.ok(neteq.targetDelayMs >= 20);
	});

	it("plays several frames of redundancy in place of a burst of loss, as DRED carries", () => {
		const lost = new Set([100, 101, 102, 103]);
		const { neteq, during } = run({ minDelayMs: 120 }, { lost, redundancy: 5 });
		assert.ok(!during.includes("expand"));
		assert.ok(neteq.lifetimeStatistics.fecPacketsReceived > 0);
		assert.ok(run({ minDelayMs: 120 }, { lost }).during.includes("expand"));
	});

	it("times arrivals with the clock it is given", () => {
		const target = (clock: boolean) => {
			let time = 0;
			const neteq = new NetEq<Payload>({ sampleRateHz: RATE, ...(clock ? { clock: { now: () => time } } : {}) });
			neteq.registerPayloadType(96, { sampleRateHz: RATE, create: () => new PcmDecoder() });
			const frame = createAudioFrame();
			for (let n = 0; n < 300; n++) {
				time = n * 20 + ((n * 37) % 80);
				neteq.insertPacket({ payloadType: 96, sequenceNumber: n, timestamp: n * FRAME }, { samples: speech(n) });
				for (let tick = 0; tick < 2; tick++) {
					time = n * 20 + tick * 10;
					neteq.getAudio(frame);
				}
			}
			return neteq.targetDelayMs;
		};
		assert.ok(target(true) > target(false) + 40);
	});

	it("refuses a payload type it does not know", () => {
		const neteq = new NetEq<Payload>({ sampleRateHz: RATE });
		assert.equal(neteq.insertPacket({ payloadType: 0, sequenceNumber: 0, timestamp: 0 }, { samples: speech(0) }), -1);
	});
});
