// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2017 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Adapted from libwebrtc modules/audio_coding/neteq/statistics_calculator_unittest.cc.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { StatisticsCalculator } from "./statistics-calculator.ts";
import { TickTimer } from "./tick-timer.ts";

describe("LifetimeStatistics", () => {
	it("TotalSamplesReceived", () => {
		const stats = new StatisticsCalculator(new TickTimer());
		stats.decodedOutputPlayed();
		for (let i = 0; i < 10; i++) {
			stats.increaseCounter(480, 48000);
		}
		assert.equal(stats.getLifetimeStatistics().totalSamplesReceived, 10 * 480);
	});

	it("SamplesConcealed", () => {
		const stats = new StatisticsCalculator();
		stats.decodedOutputPlayed();
		stats.expandedVoiceSamples(100, false);
		stats.expandedNoiseSamples(17, false);
		assert.equal(stats.getLifetimeStatistics().concealedSamples, 100 + 17);
	});

	it("carries negative corrections forward so the lifetime count stays monotonic", () => {
		const stats = new StatisticsCalculator();
		stats.decodedOutputPlayed();
		stats.expandedVoiceSamples(100, false);
		assert.equal(stats.getLifetimeStatistics().concealedSamples, 100);
		stats.expandedVoiceSamplesCorrection(-10);
		assert.equal(stats.getLifetimeStatistics().concealedSamples, 100);
		stats.expandedVoiceSamplesCorrection(20);
		assert.equal(stats.getLifetimeStatistics().concealedSamples, 110);

		stats.expandedVoiceSamplesCorrection(-17);
		assert.equal(stats.getLifetimeStatistics().concealedSamples, 110);
		stats.expandedVoiceSamples(100, false);
		assert.equal(stats.getLifetimeStatistics().concealedSamples, 110 + 100 - 17);
	});

	it("NoUpdateOnTimeStretch", () => {
		const stats = new StatisticsCalculator();
		stats.decodedOutputPlayed();
		stats.expandedVoiceSamples(100, false);
		stats.acceleratedSamples(4711);
		stats.preemptiveExpandedSamples(17);
		stats.expandedVoiceSamples(100, false);
		assert.equal(stats.getLifetimeStatistics().concealedSamples, 200);
	});
});

describe("StatisticsCalculator", () => {
	it("ExpandedSamplesCorrection", () => {
		const stats = new StatisticsCalculator();
		stats.decodedOutputPlayed();
		const output = StatisticsCalculator.emptyNetworkStatistics();
		const sampleRateHz = 48000;
		const samples10Ms = sampleRateHz / 100;
		const samplesPerPacket = (20 * sampleRateHz) / 1000;

		stats.increaseCounter(samples10Ms, sampleRateHz);
		stats.getNetworkStatistics(samplesPerPacket, output);
		assert.equal(output.expandRate, 0);
		assert.equal(output.speechExpandRate, 0);

		stats.expandedVoiceSamplesCorrection(-100);
		stats.expandedNoiseSamplesCorrection(-100);
		stats.increaseCounter(samples10Ms, sampleRateHz);
		stats.getNetworkStatistics(samplesPerPacket, output);
		assert.equal(output.expandRate, 0);
		assert.equal(output.speechExpandRate, 0);

		stats.expandedVoiceSamplesCorrection(50);
		stats.expandedNoiseSamplesCorrection(200);
		stats.increaseCounter(samples10Ms, sampleRateHz);
		stats.getNetworkStatistics(samplesPerPacket, output);
		assert.equal(output.expandRate, Math.floor(((50 + 200) << 14) / samples10Ms));
		assert.equal(output.speechExpandRate, Math.floor((50 << 14) / samples10Ms));
	});

	it("RelativePacketArrivalDelay", () => {
		const stats = new StatisticsCalculator();
		stats.relativePacketArrivalDelay(50);
		assert.equal(stats.getLifetimeStatistics().relativePacketArrivalDelayMs, 50);
		stats.relativePacketArrivalDelay(20);
		assert.equal(stats.getLifetimeStatistics().relativePacketArrivalDelayMs, 70);
	});

	it("ReceivedPacket", () => {
		const stats = new StatisticsCalculator();
		stats.receivedPacket();
		assert.equal(stats.getLifetimeStatistics().jitterBufferPacketsReceived, 1);
		stats.receivedPacket();
		assert.equal(stats.getLifetimeStatistics().jitterBufferPacketsReceived, 2);
	});

	it("InterruptionCounter", () => {
		const fsKhz = 48;
		const fsHz = fsKhz * 1000;
		const stats = new StatisticsCalculator();
		stats.decodedOutputPlayed();
		stats.endExpandEvent(fsHz);
		let lts = stats.getLifetimeStatistics();
		assert.equal(lts.interruptionCount, 0);
		assert.equal(lts.totalInterruptionDurationMs, 0);

		stats.expandedVoiceSamples(10 * fsKhz, false);
		stats.expandedNoiseSamples(139 * fsKhz, false);
		stats.endExpandEvent(fsHz);
		lts = stats.getLifetimeStatistics();
		assert.equal(lts.interruptionCount, 0);

		stats.expandedVoiceSamples(140 * fsKhz, false);
		stats.expandedNoiseSamples(11 * fsKhz, false);
		stats.endExpandEvent(fsHz);
		lts = stats.getLifetimeStatistics();
		assert.equal(lts.interruptionCount, 1);
		assert.equal(lts.totalInterruptionDurationMs, 151);

		stats.expandedVoiceSamples(100 * fsKhz, false);
		stats.expandedNoiseSamples(5000 * fsKhz, false);
		stats.endExpandEvent(fsHz);
		lts = stats.getLifetimeStatistics();
		assert.equal(lts.interruptionCount, 2);
		assert.equal(lts.totalInterruptionDurationMs, 5100 + 151);
	});

	it("counts interruptions after the first decoded output", () => {
		const fsKhz = 48;
		const fsHz = fsKhz * 1000;
		const stats = new StatisticsCalculator();
		stats.expandedVoiceSamples(151 * fsKhz, false);
		stats.endExpandEvent(fsHz);
		assert.equal(stats.getLifetimeStatistics().interruptionCount, 0);

		stats.decodedOutputPlayed();
		stats.expandedVoiceSamples(151 * fsKhz, false);
		stats.endExpandEvent(fsHz);
		assert.equal(stats.getLifetimeStatistics().interruptionCount, 1);
	});

	it("DiscardedPackets", () => {
		const stats = new StatisticsCalculator();
		assert.equal(stats.getLifetimeStatistics().packetsDiscarded, 0);
		stats.packetsDiscarded(1);
		assert.equal(stats.getLifetimeStatistics().packetsDiscarded, 1);
		stats.packetsDiscarded(10);
		assert.equal(stats.getLifetimeStatistics().packetsDiscarded, 11);
		stats.secondaryPacketsDiscarded(1);
		assert.equal(stats.getLifetimeStatistics().packetsDiscarded, 11);
		stats.flushedPacketBuffer();
		assert.equal(stats.getLifetimeStatistics().packetsDiscarded, 11);
	});

	it("JitterBufferDelay", () => {
		const stats = new StatisticsCalculator();
		let lts = stats.getLifetimeStatistics();
		assert.equal(lts.totalProcessingDelayUs, 0);
		stats.jitterBufferDelay(480, 90, 80, 70, 100 * 1000);
		lts = stats.getLifetimeStatistics();
		assert.equal(lts.jitterBufferDelayMs / 480, 90);
		assert.equal(lts.jitterBufferTargetDelayMs / 480, 80);
		assert.equal(lts.jitterBufferMinimumDelayMs / 480, 70);
		assert.equal(lts.totalProcessingDelayUs / 480, 100 * 1000);
		assert.equal(lts.jitterBufferEmittedCount, 480);
		stats.jitterBufferDelay(480, 90, 80, 70, 100 * 1000);
		lts = stats.getLifetimeStatistics();
		assert.equal(lts.jitterBufferDelayMs / 960, 90);
		assert.equal(lts.jitterBufferTargetDelayMs / 960, 80);
		assert.equal(lts.jitterBufferMinimumDelayMs / 960, 70);
		assert.equal(lts.totalProcessingDelayUs / 960, 100 * 1000);
		assert.equal(lts.jitterBufferEmittedCount, 960);
	});

	it("CountStatsAfterFirstDecodedPacket", () => {
		const stats = new StatisticsCalculator();
		stats.increaseCounter(480, 48000);
		stats.expandedVoiceSamples(480, true);
		let lts = stats.getLifetimeStatistics();
		assert.equal(lts.totalSamplesReceived, 0);
		assert.equal(lts.concealedSamples, 0);
		stats.decodedOutputPlayed();
		stats.increaseCounter(480, 48000);
		lts = stats.getLifetimeStatistics();
		assert.equal(lts.totalSamplesReceived, 480);
	});

	it("reports waiting times and starts a new period", () => {
		const stats = new StatisticsCalculator();
		stats.decodedOutputPlayed();
		for (const ms of [40, 10, 30, 21]) {
			stats.storeWaitingTime(ms);
		}
		stats.increaseCounter(480, 48000);
		stats.acceleratedSamples(120);
		const output = StatisticsCalculator.emptyNetworkStatistics();
		output.currentBufferSizeMs = 7;
		stats.getNetworkStatistics(960, output);
		assert.equal(output.currentBufferSizeMs, 7);
		assert.equal(output.accelerateRate, 4096);
		assert.equal(output.meanWaitingTimeMs, 25);
		assert.equal(output.medianWaitingTimeMs, 25);
		assert.equal(output.minWaitingTimeMs, 10);
		assert.equal(output.maxWaitingTimeMs, 40);
		assert.equal(stats.getOperationsAndState().lastWaitingTimeMs, 21);

		stats.getNetworkStatistics(960, output);
		assert.equal(output.accelerateRate, 0);
		assert.equal(output.meanWaitingTimeMs, -1);
	});

	it("keeps sums of products exact past 2^53", () => {
		const stats = new StatisticsCalculator();
		stats.jitterBufferDelay(2 ** 30, 2 ** 23, 0, 0, 0);
		stats.jitterBufferDelay(1, 1, 0, 0, 0);
		stats.jitterBufferDelay(1, 1, 0, 0, 0);
		assert.equal(stats.getLifetimeStatistics().jitterBufferDelayMs, 2 ** 53 + 2);
	});
});
