// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/decision_logic_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BufferLevelFilter } from "./buffer-level-filter.ts";
import type { Clock } from "./clock.ts";
import { createDecisionLogic, DecisionLogic } from "./decision-logic.ts";
import type { Mode, NetEqStatus } from "./neteq-controller.ts";
import { PacketArrivalHistory } from "./packet-arrival-history.ts";
import { TickTimer } from "./tick-timer.ts";

const SAMPLE_RATE = 8000;
const SAMPLES_PER_MS = SAMPLE_RATE / 1000;
const OUTPUT_SIZE_SAMPLES = SAMPLES_PER_MS * 10;
const MIN_TIMESCALE_INTERVAL = 5;

class MockPacketArrivalHistory extends PacketArrivalHistory {
	delayMs = 0;
	maxDelayMs = 0;

	constructor(clock: Clock) {
		super(clock, 2000);
	}

	override getDelayMs(_rtpTimestamp: number) {
		return this.delayMs;
	}

	override getMaxDelayMs() {
		return this.maxDelayMs;
	}
}

function createNetEqStatus(lastMode: Mode, currentDelayMs: number): NetEqStatus {
	const targetTimestamp = 1234;
	return {
		targetTimestamp,
		expandMutefactor: 0,
		lastPacketSamples: 0,
		nextPacket: { timestamp: targetTimestamp, isDtx: false, isCng: false },
		lastMode,
		playDtmf: false,
		generatedNoiseSamples: 0,
		packetBufferInfo: {
			dtxOrCng: false,
			numSamples: currentDelayMs * SAMPLES_PER_MS,
			spanSamples: currentDelayMs * SAMPLES_PER_MS,
			spanSamplesWaitTime: currentDelayMs * SAMPLES_PER_MS,
			numPackets: 1,
		},
		syncBufferSamples: 0,
	};
}

function fixture() {
	const tickTimer = new TickTimer();
	const delayManager = { targetDelayMs: 0, update() {}, reset() {} };
	const packetArrivalHistory = new MockPacketArrivalHistory(tickTimer);
	const bufferLevelFilter = new BufferLevelFilter();
	const decisionLogic = new DecisionLogic(
		{ clock: tickTimer, allowTimeStretching: true, maxPacketsInBuffer: 200, baseMinDelayMs: 0 },
		{ delayManager, bufferLevelFilter, packetArrivalHistory },
	);
	decisionLogic.setSampleRate(SAMPLE_RATE, OUTPUT_SIZE_SAMPLES);
	const decide = (status: NetEqStatus) => {
		const { operation, resetDecoder } = decisionLogic.getDecision(status);
		assert.equal(resetDecoder, false);
		return operation;
	};
	return { tickTimer, delayManager, packetArrivalHistory, decisionLogic, decide };
}

describe("DecisionLogic", () => {
	it("NormalOperation", () => {
		const { tickTimer, delayManager, packetArrivalHistory, decide } = fixture();
		delayManager.targetDelayMs = 100;
		packetArrivalHistory.delayMs = 100;
		tickTimer.increment(MIN_TIMESCALE_INTERVAL + 1);
		assert.equal(decide(createNetEqStatus("normal", 100)), "normal");
	});

	it("Accelerate", () => {
		const { tickTimer, delayManager, packetArrivalHistory, decide } = fixture();
		delayManager.targetDelayMs = 100;
		packetArrivalHistory.delayMs = 150;
		tickTimer.increment(MIN_TIMESCALE_INTERVAL + 1);
		assert.equal(decide(createNetEqStatus("normal", 100)), "accelerate");
	});

	it("FastAccelerate", () => {
		const { tickTimer, delayManager, packetArrivalHistory, decide } = fixture();
		delayManager.targetDelayMs = 100;
		packetArrivalHistory.delayMs = 500;
		tickTimer.increment(MIN_TIMESCALE_INTERVAL + 1);
		assert.equal(decide(createNetEqStatus("normal", 100)), "fastAccelerate");
	});

	it("PreemptiveExpand", () => {
		const { tickTimer, delayManager, packetArrivalHistory, decide } = fixture();
		delayManager.targetDelayMs = 100;
		packetArrivalHistory.delayMs = 50;
		tickTimer.increment(MIN_TIMESCALE_INTERVAL + 1);
		assert.equal(decide(createNetEqStatus("normal", 100)), "preemptiveExpand");
	});

	it("PostponeDecodeAfterExpand", () => {
		const { delayManager, decide } = fixture();
		delayManager.targetDelayMs = 500;
		assert.equal(decide(createNetEqStatus("expand", 200)), "expand");
		assert.equal(decide(createNetEqStatus("expand", 250)), "normal");
	});

	it("resumes decoding when the comfort noise reaches the next packet", () => {
		const { delayManager, decide } = fixture();
		delayManager.targetDelayMs = 500;
		{
			const status = createNetEqStatus("codecInternalCng", 200);
			status.generatedNoiseSamples = 400 * SAMPLES_PER_MS;
			status.nextPacket = { timestamp: status.targetTimestamp + 400 * SAMPLES_PER_MS, isDtx: false, isCng: false };
			assert.equal(decide(status), "codecInternalCng");
		}
		{
			const status = createNetEqStatus("codecInternalCng", 600);
			status.generatedNoiseSamples = 200 * SAMPLES_PER_MS;
			status.nextPacket = { timestamp: status.targetTimestamp + 400 * SAMPLES_PER_MS, isDtx: false, isCng: false };
			assert.equal(decide(status), "normal");
		}
	});

	it("CngTimeout", () => {
		const { decide } = fixture();
		const status = createNetEqStatus("codecInternalCng", 0);
		status.nextPacket = undefined;
		status.generatedNoiseSamples = SAMPLES_PER_MS * 500;
		assert.equal(decide(status), "codecInternalCng");
		status.generatedNoiseSamples = SAMPLES_PER_MS * 1010;
		assert.equal(decide(status), "expand");
	});

	it("waits six ticks after it is made, and five from the decision after a stretch", () => {
		const { tickTimer, delayManager, packetArrivalHistory, decisionLogic, decide } = fixture();
		delayManager.targetDelayMs = 100;
		packetArrivalHistory.delayMs = 150;
		for (let tick = 0; tick < MIN_TIMESCALE_INTERVAL + 1; tick++) {
			assert.equal(decide(createNetEqStatus("normal", 100)), "normal");
			tickTimer.increment();
		}
		assert.equal(decide(createNetEqStatus("normal", 100)), "accelerate");
		decisionLogic.prevTimeScale = true;
		for (let tick = 0; tick < MIN_TIMESCALE_INTERVAL; tick++) {
			tickTimer.increment();
			assert.equal(decide(createNetEqStatus(tick === 0 ? "accelerateSuccess" : "normal", 100)), "normal");
		}
		tickTimer.increment();
		assert.equal(decide(createNetEqStatus("normal", 100)), "accelerate");
	});

	it("does not wait after a stretch that failed", () => {
		const { tickTimer, delayManager, packetArrivalHistory, decisionLogic, decide } = fixture();
		delayManager.targetDelayMs = 100;
		packetArrivalHistory.delayMs = 150;
		tickTimer.increment(MIN_TIMESCALE_INTERVAL + 1);
		decisionLogic.prevTimeScale = true;
		assert.equal(decide(createNetEqStatus("accelerateFail", 100)), "accelerate");
	});

	it("does not stretch when it may not, or after an expand, or with DTMF to play", () => {
		const tickTimer = new TickTimer();
		const logic = new DecisionLogic(
			{ clock: tickTimer, sampleRate: SAMPLE_RATE, allowTimeStretching: false },
			{ delayManager: { targetDelayMs: 100, update() {}, reset() {} } },
		);
		tickTimer.increment(MIN_TIMESCALE_INTERVAL + 1);
		const status = createNetEqStatus("normal", 100);
		assert.equal(logic.getDecision(status).operation, "normal");
		const { delayManager, packetArrivalHistory, decide } = fixture();
		delayManager.targetDelayMs = 100;
		packetArrivalHistory.delayMs = 500;
		assert.equal(decide(createNetEqStatus("expand", 100)), "normal");
		assert.equal(decide({ ...createNetEqStatus("normal", 100), playDtmf: true }), "normal");
		assert.equal(decide(createNetEqStatus("codecPlc", 100)), "fastAccelerate");
	});

	it("takes what a stretch removed off the filtered level", () => {
		const { delayManager, decisionLogic, decide } = fixture();
		delayManager.targetDelayMs = 20;
		decide(createNetEqStatus("normal", 100));
		assert.equal(decisionLogic.filteredBufferLevel, 16);
		decisionLogic.sampleMemory = 10;
		decisionLogic.prevTimeScale = true;
		decide(createNetEqStatus("accelerateSuccess", 100));
		assert.equal(decisionLogic.filteredBufferLevel, 16 + 15 - 10);
		assert.equal(decisionLogic.prevTimeScale, false);
		decisionLogic.prevTimeScale = true;
		decide(createNetEqStatus("accelerateFail", 100));
		assert.equal(decisionLogic.filteredBufferLevel, 21 + 15);
	});

	it("leaves the filter alone in noise and concealment, and sets it after a flush", () => {
		const { delayManager, decisionLogic, decide } = fixture();
		delayManager.targetDelayMs = 20;
		decide(createNetEqStatus("expand", 100));
		decide(createNetEqStatus("rfc3389Cng", 100));
		assert.equal(decisionLogic.filteredBufferLevel, 0);
		decisionLogic.packetArrived(SAMPLE_RATE, false, {
			packetLengthSamples: 160,
			mainTimestamp: 0,
			mainSequenceNumber: 0,
			isCngOrDtmf: false,
			isDtx: false,
			bufferFlush: true,
		});
		decide(createNetEqStatus("normal", 100));
		assert.equal(decisionLogic.filteredBufferLevel, 800);
		decide(createNetEqStatus("normal", 50));
		assert.equal(decisionLogic.filteredBufferLevel, 792);
	});

	it("resets after an error, or conceals when there is no packet", () => {
		const { decide } = fixture();
		assert.equal(decide(createNetEqStatus("error", 100)), "undefined");
		assert.equal(decide({ ...createNetEqStatus("error", 100), nextPacket: undefined }), "expand");
	});

	it("resets for a packet behind the one due, up to 5 s behind", () => {
		const { delayManager, decide } = fixture();
		delayManager.targetDelayMs = 20;
		const behind = (samples: number) => {
			const status = createNetEqStatus("normal", 100);
			status.nextPacket = { timestamp: status.targetTimestamp - samples, isDtx: false, isCng: false };
			return decide(status);
		};
		assert.equal(behind(1), "undefined");
		assert.equal(behind(5000 * SAMPLES_PER_MS - 1), "undefined");
		assert.equal(behind(5000 * SAMPLES_PER_MS), "expand");
	});

	it("merges after an expand once it has concealed up to the next packet", () => {
		const { delayManager, decide } = fixture();
		delayManager.targetDelayMs = 100;
		const status = createNetEqStatus("expand", 100);
		status.expandMutefactor = 16384;
		status.nextPacket = { timestamp: status.targetTimestamp + 160, isDtx: false, isCng: false };
		status.generatedNoiseSamples = 159;
		assert.equal(decide(status), "expand");
		status.generatedNoiseSamples = 160;
		assert.equal(decide(status), "merge");
		status.lastMode = "codecPlc";
		assert.equal(decide(status), "normal");
		status.lastMode = "normal";
		assert.equal(decide(status), "expand");
		status.playDtmf = true;
		assert.equal(decide(status), "dtmf");
	});

	for (const rate of [SAMPLE_RATE, 44100]) {
		it(`plays comfort noise ahead beyond 1.5 times the target delay at ${rate} Hz`, () => {
			const { delayManager, decisionLogic, decide } = fixture();
			decisionLogic.setSampleRate(rate, rate / 100);
			delayManager.targetDelayMs = 100;
			const optimal = rate / 10;
			const status = createNetEqStatus("rfc3389Cng", 100);
			status.nextPacket = { timestamp: status.targetTimestamp + optimal + optimal / 2, isDtx: false, isCng: true };
			assert.equal(decide(status), "rfc3389CngNoPacket");
			assert.equal(decisionLogic.noiseFastForward, 0);
			status.nextPacket.timestamp += 1;
			assert.equal(decide(status), "rfc3389CngNoPacket");
			assert.equal(decisionLogic.noiseFastForward, optimal / 2 + 1);
			status.nextPacket.timestamp = status.targetTimestamp;
			assert.equal(decide(status), "rfc3389Cng");
			assert.equal(decisionLogic.noiseFastForward, 0);
		});
	}

	it("plays DTMF, or goes on with comfort noise, when there is no packet", () => {
		const { decide } = fixture();
		const status = { ...createNetEqStatus("normal", 0), nextPacket: undefined };
		assert.equal(decide(status), "expand");
		assert.equal(decide({ ...status, playDtmf: true }), "dtmf");
		assert.equal(decide({ ...status, lastMode: "rfc3389Cng" }), "rfc3389CngNoPacket");
	});

	it("is what createDecisionLogic makes, with NetEq's interface", () => {
		const tickTimer = new TickTimer();
		const controller = createDecisionLogic({
			clock: tickTimer,
			allowTimeStretching: true,
			enableRtxHandling: false,
			maxPacketsInBuffer: 200,
			baseMinDelayMs: 0,
		});
		controller.setSampleRate(SAMPLE_RATE, OUTPUT_SIZE_SAMPLES);
		const info = {
			packetLengthSamples: 160,
			mainTimestamp: 0,
			mainSequenceNumber: 0,
			isCngOrDtmf: false,
			isDtx: false,
			bufferFlush: false,
		};
		assert.equal(controller.packetArrived(SAMPLE_RATE, true, info), undefined);
		tickTimer.increment(4);
		assert.equal(controller.packetArrived(SAMPLE_RATE, true, { ...info, mainTimestamp: 160 }), 20);
		assert.equal(
			controller.packetArrived(SAMPLE_RATE, true, { ...info, mainTimestamp: 320, isCngOrDtmf: true }),
			undefined,
		);
		assert.equal(controller.packetArrived(SAMPLE_RATE, false, { ...info, mainTimestamp: 320 }), undefined);
		assert.equal(controller.packetLengthSamples, 160);
		assert.equal(controller.targetLevelMs, 80);
		assert.equal(controller.unlimitedTargetLevelMs, 80);
		assert.equal(controller.peakFound, false);
		assert.equal(controller.getBaseMinimumDelay(), 0);
		controller.softReset();
		assert.equal(controller.packetLengthSamples, 0);
	});
});
