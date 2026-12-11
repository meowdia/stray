// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2013 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/statistics_calculator.cc, api/neteq/neteq.h.

import type { TickTimer } from "./tick-timer.ts";

// Rates are Q14 fractions (16384 = 100%).
export interface NetEqNetworkStatistics {
	currentBufferSizeMs: number;
	preferredBufferSizeMs: number;
	// 1 if jitter peaks increased the target delay, 0 otherwise.
	jitterPeaksFound: number;
	expandRate: number;
	speechExpandRate: number;
	preemptiveRate: number;
	accelerateRate: number;
	secondaryDecodedRate: number;
	// Discarded secondary samples as a fraction of all decoded and discarded secondary samples.
	secondaryDiscardedRate: number;
	// Waiting times measure arrival to decoding. All four are -1 for an empty reporting interval.
	meanWaitingTimeMs: number;
	medianWaitingTimeMs: number;
	minWaitingTimeMs: number;
	maxWaitingTimeMs: number;
}

export interface NetEqLifetimeStatistics {
	totalSamplesReceived: number;
	concealedSamples: number;
	concealmentEvents: number;
	jitterBufferDelayMs: number;
	jitterBufferEmittedCount: number;
	jitterBufferTargetDelayMs: number;
	jitterBufferMinimumDelayMs: number;
	insertedSamplesForDeceleration: number;
	removedSamplesForAcceleration: number;
	silentConcealedSamples: number;
	fecPacketsReceived: number;
	fecPacketsDiscarded: number;
	packetsDiscarded: number;
	delayedPacketOutageSamples: number;
	delayedPacketOutageEvents: number;
	// Sum of packet arrival delays relative to the fastest recent packet.
	relativePacketArrivalDelayMs: number;
	jitterBufferPacketsReceived: number;
	// Counts concealment events lasting at least 150 ms.
	interruptionCount: number;
	totalInterruptionDurationMs: number;
	generatedNoiseSamples: number;
	totalProcessingDelayUs: number;
}

export interface NetEqOperationsAndState {
	preemptiveSamples: number;
	accelerateSamples: number;
	packetBufferFlushes: number;
	lastWaitingTimeMs: number;
	// Combined duration of audio in the packet and sync buffers.
	currentBufferSizeMs: number;
	currentFrameSizeMs: number;
	nextPacketAvailable: boolean;
}

const MAX_REPORT_PERIOD_SECONDS = 60;
const MAX_WAITING_TIMES = 100;
const MIN_INTERRUPTION_MS = 150;

function correctSampleCount(current: number, correction: number) {
	const count = current + correction;
	return correction < 0 ? Math.max(count, 0) : count;
}

function addWeightedDelay(total: bigint, delay: number, samples: bigint) {
	return BigInt.asUintN(64, total + BigInt(Math.trunc(delay)) * samples);
}

// Correct an upward rounding error if floating-point division crossed an integer boundary.
function divide(numerator: number, denominator: number) {
	const quotient = Math.floor(numerator / denominator);
	return quotient * denominator > numerator ? quotient - 1 : quotient;
}

function calculateQ14Ratio(numerator: number, denominator: number) {
	if (numerator === 0) {
		return 0;
	}
	if (numerator < denominator) {
		return Math.floor((numerator * 16384) / denominator);
	}
	return 1 << 14;
}

export class StatisticsCalculator {
	readonly #lifetimeStats: NetEqLifetimeStatistics;
	// These sample-weighted sums can exceed the exact integer range of a number. Accumulate modulo 2^64.
	#jitterBufferDelayMs = 0n;
	#jitterBufferTargetDelayMs = 0n;
	#jitterBufferMinimumDelayMs = 0n;
	#totalProcessingDelayUs = 0n;
	readonly #operationsAndState: NetEqOperationsAndState;
	#concealedSamplesCorrection = 0;
	#silentConcealedSamplesCorrection = 0;
	#preemptiveSamples = 0;
	#accelerateSamples = 0;
	#expandedSpeechSamples = 0;
	#expandedNoiseSamples = 0;
	#concealedSamplesAtEventEnd = 0;
	#timestampsSinceLastReport = 0;
	readonly #waitingTimes: number[] = [];
	#secondaryDecodedSamples = 0;
	#discardedSecondaryPackets = 0;
	#decodedOutputPlayed = false;

	constructor(_tickTimer?: TickTimer) {
		this.#lifetimeStats = StatisticsCalculator.emptyLifetimeStatistics();
		this.#operationsAndState = StatisticsCalculator.emptyOperationsAndState();
	}

	static emptyNetworkStatistics(): NetEqNetworkStatistics {
		return {
			currentBufferSizeMs: 0,
			preferredBufferSizeMs: 0,
			jitterPeaksFound: 0,
			expandRate: 0,
			speechExpandRate: 0,
			preemptiveRate: 0,
			accelerateRate: 0,
			secondaryDecodedRate: 0,
			secondaryDiscardedRate: 0,
			meanWaitingTimeMs: 0,
			medianWaitingTimeMs: 0,
			minWaitingTimeMs: 0,
			maxWaitingTimeMs: 0,
		};
	}

	static emptyLifetimeStatistics(): NetEqLifetimeStatistics {
		return {
			totalSamplesReceived: 0,
			concealedSamples: 0,
			concealmentEvents: 0,
			jitterBufferDelayMs: 0,
			jitterBufferEmittedCount: 0,
			jitterBufferTargetDelayMs: 0,
			jitterBufferMinimumDelayMs: 0,
			insertedSamplesForDeceleration: 0,
			removedSamplesForAcceleration: 0,
			silentConcealedSamples: 0,
			fecPacketsReceived: 0,
			fecPacketsDiscarded: 0,
			packetsDiscarded: 0,
			delayedPacketOutageSamples: 0,
			delayedPacketOutageEvents: 0,
			relativePacketArrivalDelayMs: 0,
			jitterBufferPacketsReceived: 0,
			interruptionCount: 0,
			totalInterruptionDurationMs: 0,
			generatedNoiseSamples: 0,
			totalProcessingDelayUs: 0,
		};
	}

	static emptyOperationsAndState(): NetEqOperationsAndState {
		return {
			preemptiveSamples: 0,
			accelerateSamples: 0,
			packetBufferFlushes: 0,
			lastWaitingTimeMs: 0,
			currentBufferSizeMs: 0,
			currentFrameSizeMs: 0,
			nextPacketAvailable: false,
		};
	}

	reset() {
		this.#preemptiveSamples = 0;
		this.#accelerateSamples = 0;
		this.#expandedSpeechSamples = 0;
		this.#expandedNoiseSamples = 0;
		this.#secondaryDecodedSamples = 0;
		this.#discardedSecondaryPackets = 0;
		this.#waitingTimes.length = 0;
	}

	// Restart the sample count used as the denominator for this reporting interval.
	resetMcu() {
		this.#timestampsSinceLastReport = 0;
	}

	expandedVoiceSamples(numSamples: number, isNewConcealmentEvent: boolean) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedSpeechSamples += numSamples;
		this.#correctConcealedSamples(numSamples, true);
		this.#lifetimeStats.concealmentEvents += isNewConcealmentEvent ? 1 : 0;
	}

	expandedNoiseSamples(numSamples: number, isNewConcealmentEvent: boolean) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedNoiseSamples += numSamples;
		this.#correctConcealedSamples(numSamples, false);
		this.#lifetimeStats.concealmentEvents += isNewConcealmentEvent ? 1 : 0;
	}

	expandedVoiceSamplesCorrection(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedSpeechSamples = correctSampleCount(this.#expandedSpeechSamples, numSamples);
		this.#correctConcealedSamples(numSamples, true);
	}

	expandedNoiseSamplesCorrection(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#expandedNoiseSamples = correctSampleCount(this.#expandedNoiseSamples, numSamples);
		this.#correctConcealedSamples(numSamples, false);
	}

	decodedOutputPlayed() {
		this.#decodedOutputPlayed = true;
	}

	endExpandEvent(fsHz: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		const eventDurationMs =
			divide(1000 * (this.#lifetimeStats.concealedSamples - this.#concealedSamplesAtEventEnd), fsHz) | 0;
		if (eventDurationMs >= MIN_INTERRUPTION_MS) {
			this.#lifetimeStats.interruptionCount = (this.#lifetimeStats.interruptionCount + 1) | 0;
			this.#lifetimeStats.totalInterruptionDurationMs =
				(this.#lifetimeStats.totalInterruptionDurationMs + eventDurationMs) | 0;
		}
		this.#concealedSamplesAtEventEnd = this.#lifetimeStats.concealedSamples;
	}

	// Apply negative corrections to future samples so that lifetime counters remain monotonic.
	#correctConcealedSamples(numSamples: number, isVoice: boolean) {
		if (numSamples < 0) {
			this.#concealedSamplesCorrection -= numSamples;
			if (!isVoice) {
				this.#silentConcealedSamplesCorrection -= numSamples;
			}
			return;
		}
		const canceledOut = Math.min(numSamples, this.#concealedSamplesCorrection);
		this.#concealedSamplesCorrection -= canceledOut;
		this.#lifetimeStats.concealedSamples += numSamples - canceledOut;
		if (!isVoice) {
			const silentCanceledOut = Math.min(numSamples, this.#silentConcealedSamplesCorrection);
			this.#silentConcealedSamplesCorrection -= silentCanceledOut;
			this.#lifetimeStats.silentConcealedSamples += numSamples - silentCanceledOut;
		}
	}

	preemptiveExpandedSamples(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#preemptiveSamples += numSamples;
		this.#operationsAndState.preemptiveSamples += numSamples;
		this.#lifetimeStats.insertedSamplesForDeceleration += numSamples;
	}

	acceleratedSamples(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#accelerateSamples += numSamples;
		this.#operationsAndState.accelerateSamples += numSamples;
		this.#lifetimeStats.removedSamplesForAcceleration += numSamples;
	}

	generatedNoiseSamples(numSamples: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#lifetimeStats.generatedNoiseSamples += numSamples;
	}

	packetsDiscarded(numPackets: number) {
		this.#lifetimeStats.packetsDiscarded += numPackets;
	}

	secondaryPacketsDiscarded(numPackets: number) {
		this.#discardedSecondaryPackets += numPackets;
		this.#lifetimeStats.fecPacketsDiscarded += numPackets;
	}

	secondaryPacketsReceived(numPackets: number) {
		this.#lifetimeStats.fecPacketsReceived += numPackets;
	}

	increaseCounter(numSamples: number, fsHz: number) {
		if (!this.#decodedOutputPlayed) {
			return;
		}
		this.#timestampsSinceLastReport = (this.#timestampsSinceLastReport + (numSamples >>> 0)) >>> 0;
		if (this.#timestampsSinceLastReport > Math.imul(fsHz, MAX_REPORT_PERIOD_SECONDS) >>> 0) {
			this.#timestampsSinceLastReport = 0;
		}
		this.#lifetimeStats.totalSamplesReceived += numSamples;
	}

	jitterBufferDelay(
		numSamples: number,
		waitingTimeMs: number,
		targetDelayMs: number,
		unlimitedTargetDelayMs: number,
		processingDelayUs: number,
	) {
		const samples = BigInt(Math.trunc(numSamples));
		this.#jitterBufferDelayMs = addWeightedDelay(this.#jitterBufferDelayMs, waitingTimeMs, samples);
		this.#jitterBufferTargetDelayMs = addWeightedDelay(this.#jitterBufferTargetDelayMs, targetDelayMs, samples);
		this.#jitterBufferMinimumDelayMs = addWeightedDelay(
			this.#jitterBufferMinimumDelayMs,
			unlimitedTargetDelayMs,
			samples,
		);
		this.#lifetimeStats.jitterBufferEmittedCount += numSamples;
		this.#totalProcessingDelayUs = addWeightedDelay(this.#totalProcessingDelayUs, processingDelayUs, samples);
	}

	storeWaitingTime(waitingTimeMs: number) {
		if (this.#waitingTimes.length === MAX_WAITING_TIMES) {
			this.#waitingTimes.shift();
		}
		this.#waitingTimes.push(waitingTimeMs);
		this.#operationsAndState.lastWaitingTimeMs = waitingTimeMs;
	}

	secondaryDecodedSamples(numSamples: number) {
		this.#secondaryDecodedSamples = (this.#secondaryDecodedSamples + numSamples) >>> 0;
	}

	flushedPacketBuffer() {
		this.#operationsAndState.packetBufferFlushes++;
	}

	receivedPacket() {
		this.#lifetimeStats.jitterBufferPacketsReceived++;
	}

	relativePacketArrivalDelay(delayMs: number) {
		this.#lifetimeStats.relativePacketArrivalDelayMs += delayMs;
	}

	logDelayedPacketOutageEvent(numSamples: number, _fsHz: number) {
		this.#lifetimeStats.delayedPacketOutageSamples += numSamples;
		this.#lifetimeStats.delayedPacketOutageEvents++;
	}

	// Write rates and waiting times into stats and reset their reporting interval.
	getNetworkStatistics(samplesPerPacket: number, stats: NetEqNetworkStatistics) {
		const timestamps = this.#timestampsSinceLastReport;
		stats.accelerateRate = calculateQ14Ratio(this.#accelerateSamples, timestamps);
		stats.preemptiveRate = calculateQ14Ratio(this.#preemptiveSamples, timestamps);
		stats.expandRate = calculateQ14Ratio(this.#expandedSpeechSamples + this.#expandedNoiseSamples, timestamps);
		stats.speechExpandRate = calculateQ14Ratio(this.#expandedSpeechSamples, timestamps);
		stats.secondaryDecodedRate = calculateQ14Ratio(this.#secondaryDecodedSamples, timestamps);
		const discardedSecondarySamples = this.#discardedSecondaryPackets * samplesPerPacket;
		stats.secondaryDiscardedRate = calculateQ14Ratio(
			discardedSecondarySamples,
			(discardedSecondarySamples + this.#secondaryDecodedSamples) >>> 0,
		);

		const waitingTimes = this.#waitingTimes;
		if (waitingTimes.length === 0) {
			stats.meanWaitingTimeMs = -1;
			stats.medianWaitingTimeMs = -1;
			stats.minWaitingTimeMs = -1;
			stats.maxWaitingTimeMs = -1;
		} else {
			waitingTimes.sort((a, b) => a - b);
			const middleLeft = waitingTimes[(waitingTimes.length - 1) >> 1] ?? 0;
			const middleRight = waitingTimes[waitingTimes.length >> 1] ?? 0;
			stats.medianWaitingTimeMs = Math.trunc(((middleLeft + middleRight) | 0) / 2);
			stats.minWaitingTimeMs = waitingTimes[0] ?? 0;
			stats.maxWaitingTimeMs = waitingTimes.at(-1) ?? 0;
			let sum = 0;
			for (const time of waitingTimes) {
				sum += time;
			}
			stats.meanWaitingTimeMs = Math.trunc(sum / waitingTimes.length);
		}

		this.resetMcu();
		this.reset();
	}

	getLifetimeStatistics(): NetEqLifetimeStatistics {
		return {
			...this.#lifetimeStats,
			jitterBufferDelayMs: Number(this.#jitterBufferDelayMs),
			jitterBufferTargetDelayMs: Number(this.#jitterBufferTargetDelayMs),
			jitterBufferMinimumDelayMs: Number(this.#jitterBufferMinimumDelayMs),
			totalProcessingDelayUs: Number(this.#totalProcessingDelayUs),
		};
	}

	getOperationsAndState(): NetEqOperationsAndState {
		return { ...this.#operationsAndState };
	}
}
