// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2013 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/decision_logic.cc and api/neteq/delay_manager_interface.h.

import { BufferLevelFilter } from "./buffer-level-filter.ts";
import type { Clock } from "./clock.ts";
import { DelayConstraints } from "./delay-constraints.ts";
import { DelayManager, type DelayManagerConfig } from "./delay-manager.ts";
import type {
	Decision,
	Mode,
	NetEqController,
	NetEqControllerConfig,
	NetEqControllerFactory,
	NetEqOperation,
	NetEqStatus,
	PacketArrivedInfo,
	PacketInfo,
} from "./neteq-controller.ts";
import { PacketArrivalHistory } from "./packet-arrival-history.ts";
import { PacketBuffer } from "./packet-buffer.ts";
import { SAMPLE_RATES } from "./sample-rate.ts";

export { SAMPLE_RATES } from "./sample-rate.ts";

type StretchOperation = "normal" | "accelerate" | "fastAccelerate" | "preemptiveExpand";

const MIN_RESUME_BUFFER_PERCENT = 50;
const TARGET_LEVEL_WINDOW_MS = 100;
// A stretch moves the delay by up to 15 ms, rounded up to the next 10 ms tick.
const DELAY_ADJUSTMENT_GRANULARITY_MS = 20;
const PACKET_HISTORY_SIZE_MS = 2000;
const CNG_TIMEOUT_MS = 1000;
const MIN_TIMESCALE_INTERVAL_TICKS = 5;
const MS_PER_TICK = 10;

const INT32_MAX = 2 ** 31 - 1;
const INT32_MIN = -(2 ** 31);

const isTimestretch = (mode: Mode) =>
	mode === "accelerateSuccess" ||
	mode === "accelerateLowEnergy" ||
	mode === "preemptiveExpandSuccess" ||
	mode === "preemptiveExpandLowEnergy";
const isCng = (mode: Mode) => mode === "rfc3389Cng" || mode === "codecInternalCng";
const isExpand = (mode: Mode) => mode === "expand" || mode === "codecPlc";

export interface DelayManagerInterface {
	update(arrivalDelayMs: number, reordered: boolean, info: PacketArrivedInfo): void;
	reset(): void;
	readonly targetDelayMs: number;
}

export interface DecisionLogicConfig {
	clock: Clock;
	sampleRate?: number;
	outputSizeSamples?: number;
	allowTimeStretching?: boolean;
	// Accepted for compatibility with NetEqControllerConfig.
	enableRtxHandling?: boolean;
	maxPacketsInBuffer?: number;
	baseMinDelayMs?: number;
	delayManager?: Partial<DelayManagerConfig>;
}

export interface DecisionLogicParts {
	delayManager?: DelayManagerInterface;
	bufferLevelFilter?: BufferLevelFilter;
	packetArrivalHistory?: PacketArrivalHistory;
}

export class DecisionLogic implements NetEqController {
	readonly #clock: Clock;
	readonly #delayManager: DelayManagerInterface;
	readonly #delayConstraints: DelayConstraints;
	readonly #bufferLevelFilter: BufferLevelFilter;
	readonly #packetArrivalHistory: PacketArrivalHistory;
	#sampleRateKhz = 0;
	#noiseFastForward = 0;
	#packetLengthSamples = 0;
	#sampleMemory = 0;
	#prevTimeScale = false;
	readonly #allowTimeStretching: boolean;
	#timescaleFrom = 0;
	#timescaleMs = 0;
	#bufferFlush = false;

	constructor(config: DecisionLogicConfig, parts: DecisionLogicParts = {}) {
		this.#clock = config.clock;
		this.#delayManager = parts.delayManager ?? new DelayManager(config.clock, config.delayManager);
		this.#delayConstraints = new DelayConstraints(config.maxPacketsInBuffer ?? 200, config.baseMinDelayMs ?? 0);
		this.#bufferLevelFilter = parts.bufferLevelFilter ?? new BufferLevelFilter();
		this.#packetArrivalHistory =
			parts.packetArrivalHistory ?? new PacketArrivalHistory(config.clock, PACKET_HISTORY_SIZE_MS);
		this.#allowTimeStretching = config.allowTimeStretching ?? true;
		this.#startTimescaleCountdown(MIN_TIMESCALE_INTERVAL_TICKS + 1);
		const sampleRate = config.sampleRate ?? 48000;
		this.setSampleRate(sampleRate, config.outputSizeSamples ?? sampleRate / 100);
	}

	reset() {}

	softReset() {
		this.#packetLengthSamples = 0;
		this.#sampleMemory = 0;
		this.#prevTimeScale = false;
		this.#startTimescaleCountdown(MIN_TIMESCALE_INTERVAL_TICKS + 1);
		this.#delayManager.reset();
		this.#bufferLevelFilter.reset();
		this.#packetArrivalHistory.reset();
	}

	setSampleRate(fsHz: number, _outputSizeSamples: number) {
		if (!SAMPLE_RATES.includes(fsHz)) {
			throw new RangeError(`The sample rate must be one of ${SAMPLE_RATES.join(", ")} Hz`);
		}
		this.#sampleRateKhz = fsHz / 1000;
		this.#packetArrivalHistory.sampleRate = fsHz;
	}

	getDecision(status: NetEqStatus): Decision {
		return { operation: this.#decide(status), resetDecoder: false };
	}

	#decide(status: NetEqStatus): NetEqOperation {
		this.#prevTimeScale &&= isTimestretch(status.lastMode);
		if (this.#prevTimeScale) {
			this.#startTimescaleCountdown(MIN_TIMESCALE_INTERVAL_TICKS);
		}
		if (!isCng(status.lastMode) && !isExpand(status.lastMode)) {
			this.#filterBufferLevel(status.packetBufferInfo.spanSamples);
		}

		if (status.lastMode === "error") {
			return status.nextPacket ? "undefined" : "expand";
		}

		const next = status.nextPacket;
		if (next?.isCng) {
			return this.#cngOperation(status, next);
		}
		if (!next || this.#postponeDecode(status)) {
			return this.#noPacket(status);
		}

		const targetTimestamp = status.targetTimestamp >>> 0;
		const nextTimestamp = next.timestamp >>> 0;
		if (targetTimestamp === nextTimestamp) {
			return this.#expectedPacketAvailable(status);
		}
		if (!PacketBuffer.isObsoleteTimestamp(nextTimestamp, targetTimestamp, 5000 * this.#sampleRateKhz)) {
			return this.#futurePacketAvailable(status, next);
		}
		// A packet behind the playout timestamp can signal a new stream or codec.
		return "undefined";
	}

	get targetLevelMs() {
		return this.#delayConstraints.clamp(this.unlimitedTargetLevelMs);
	}

	get unlimitedTargetLevelMs() {
		return this.#delayManager.targetDelayMs;
	}

	get filteredBufferLevel() {
		return this.#bufferLevelFilter.filteredCurrentLevel;
	}

	packetArrived(fsHz: number, shouldUpdateStats: boolean, info: PacketArrivedInfo) {
		this.#bufferFlush ||= info.bufferFlush;
		if (!shouldUpdateStats || info.isCngOrDtmf) {
			return undefined;
		}
		if (info.packetLengthSamples > 0 && fsHz > 0 && info.packetLengthSamples !== this.#packetLengthSamples) {
			this.#packetLengthSamples = info.packetLengthSamples;
			const packetLengthMs = (this.#packetLengthSamples * 1000) / fsHz;
			this.#delayConstraints.setPacketAudioLength(fsHz === 44100 ? packetLengthMs : Math.trunc(packetLengthMs));
		}
		const inserted = this.#packetArrivalHistory.insert(info.mainTimestamp, info.packetLengthSamples | 0);
		if (!inserted || this.#packetArrivalHistory.size < 2) {
			return undefined;
		}
		const arrivalDelayMs = this.#packetArrivalHistory.getDelayMs(info.mainTimestamp);
		const reordered = !this.#packetArrivalHistory.isNewestRtpTimestamp(info.mainTimestamp);
		this.#delayManager.update(arrivalDelayMs, reordered, info);
		return arrivalDelayMs;
	}

	registerEmptyPacket() {}

	setMaximumDelay(delayMs: number) {
		return this.#delayConstraints.setMaximumDelay(delayMs);
	}

	setMinimumDelay(delayMs: number) {
		return this.#delayConstraints.setMinimumDelay(delayMs);
	}

	setBaseMinimumDelay(delayMs: number) {
		return this.#delayConstraints.setBaseMinimumDelay(delayMs);
	}

	getBaseMinimumDelay() {
		return this.#delayConstraints.baseMinimumDelay;
	}

	get baseMinimumDelay() {
		return this.#delayConstraints.baseMinimumDelay;
	}

	get peakFound() {
		return false;
	}

	expandDecision(_operation: NetEqOperation) {}

	notifyMutedState() {}

	// Positive values count samples removed by acceleration. Negative values count samples added by expansion.
	addSampleMemory(value: number) {
		this.#sampleMemory = (this.#sampleMemory + value) | 0;
	}

	get sampleMemory() {
		return this.#sampleMemory;
	}

	set sampleMemory(value: number) {
		this.#sampleMemory = value | 0;
	}

	get noiseFastForward() {
		return this.#noiseFastForward;
	}

	get packetLengthSamples() {
		return this.#packetLengthSamples;
	}

	set packetLengthSamples(value: number) {
		this.#packetLengthSamples = value;
	}

	get prevTimeScale() {
		return this.#prevTimeScale;
	}

	set prevTimeScale(value: boolean) {
		this.#prevTimeScale = value;
	}

	#startTimescaleCountdown(ticks: number) {
		this.#timescaleFrom = this.#clock.now();
		this.#timescaleMs = ticks * MS_PER_TICK;
	}

	#timescaleAllowed() {
		return this.#clock.now() - this.#timescaleFrom >= this.#timescaleMs;
	}

	#filterBufferLevel(bufferSizeSamples: number) {
		this.#bufferLevelFilter.setTargetBufferLevel(this.targetLevelMs);
		const timeStretchedSamples = this.#prevTimeScale ? this.#sampleMemory : 0;
		if (this.#bufferFlush) {
			this.#bufferLevelFilter.setFilteredBufferLevel(bufferSizeSamples);
			this.#bufferFlush = false;
		} else {
			this.#bufferLevelFilter.update(bufferSizeSamples, timeStretchedSamples);
		}
		this.#prevTimeScale = false;
	}

	#cngOperation(status: NetEqStatus, next: PacketInfo): NetEqOperation {
		let timestampDiff = (status.generatedNoiseSamples + status.targetTimestamp - next.timestamp) | 0;
		const targetDelaySamples = Math.trunc(Math.trunc(this.targetLevelMs) * this.#sampleRateKhz);
		const excessWaitingSamples = -timestampDiff - targetDelaySamples;
		if (excessWaitingSamples > Math.trunc(targetDelaySamples / 2)) {
			// If the wait exceeds 1.5 times the target delay, skip enough noise to restore the target.
			this.#noiseFastForward += excessWaitingSamples;
			timestampDiff = Math.min(INT32_MAX, Math.max(INT32_MIN, timestampDiff + excessWaitingSamples));
		}
		if (timestampDiff < 0 && status.lastMode === "rfc3389Cng") {
			return "rfc3389CngNoPacket";
		}
		this.#noiseFastForward = 0;
		return "rfc3389Cng";
	}

	#noPacket(status: NetEqStatus): NetEqOperation {
		switch (status.lastMode) {
			case "rfc3389Cng":
				return "rfc3389CngNoPacket";
			case "codecInternalCng":
				if (status.generatedNoiseSamples > CNG_TIMEOUT_MS * this.#sampleRateKhz) {
					return "expand";
				}
				return "codecInternalCng";
			default:
				return status.playDtmf ? "dtmf" : "expand";
		}
	}

	#expectedPacketAvailable(status: NetEqStatus): NetEqOperation {
		if (this.#allowTimeStretching && status.lastMode !== "expand" && !status.playDtmf) {
			const playoutTimestamp = (status.targetTimestamp - status.syncBufferSamples) >>> 0;
			return this.#timeStretch(this.#packetArrivalHistory.getDelayMs(playoutTimestamp));
		}
		return "normal";
	}

	#timeStretch(playoutDelayMs: number): StretchOperation {
		const lowLimit = this.targetLevelMs;
		const highLimit = lowLimit + this.#packetArrivalHistory.getMaxDelayMs() + DELAY_ADJUSTMENT_GRANULARITY_MS;
		if (playoutDelayMs >= highLimit * 4) {
			return "fastAccelerate";
		}
		if (this.#timescaleAllowed()) {
			if (playoutDelayMs >= highLimit) {
				return "accelerate";
			}
			if (playoutDelayMs < lowLimit) {
				return "preemptiveExpand";
			}
		}
		return "normal";
	}

	#futurePacketAvailable(status: NetEqStatus, next: PacketInfo): NetEqOperation {
		const bufferDelaySamples = status.packetBufferInfo.spanSamplesWaitTime | 0;
		const bufferDelayMs = Math.trunc(bufferDelaySamples / this.#sampleRateKhz);
		const timestampLeap = (next.timestamp - status.targetTimestamp) >>> 0;
		if (timestampLeap > status.generatedNoiseSamples && !this.#aboveTargetDelay(bufferDelayMs)) {
			return this.#noPacket(status);
		}
		if (timestampLeap !== status.generatedNoiseSamples) {
			// Rebase the filter after a discontinuity in playout delay.
			this.#bufferLevelFilter.setFilteredBufferLevel(bufferDelaySamples);
		}
		switch (status.lastMode) {
			case "expand":
				return "merge";
			case "codecPlc":
			case "rfc3389Cng":
			case "codecInternalCng":
				return "normal";
			default:
				return status.playDtmf ? "dtmf" : "expand";
		}
	}

	// Let the buffer refill during concealment to avoid another underrun when decoding resumes.
	#postponeDecode(status: NetEqStatus) {
		const minBufferLevelSamples = Math.trunc(
			(this.targetLevelMs * this.#sampleRateKhz * MIN_RESUME_BUFFER_PERCENT) / 100,
		);
		if (status.packetBufferInfo.spanSamplesWaitTime >= minBufferLevelSamples || status.packetBufferInfo.dtxOrCng) {
			return false;
		}
		if (isCng(status.lastMode)) {
			return true;
		}
		// The signed Q14 gain falls below one half once concealment has faded sufficiently.
		return isExpand(status.lastMode) && (status.expandMutefactor << 16) >> 16 < 16384 / 2;
	}

	#aboveTargetDelay(bufferDelayMs: number) {
		return bufferDelayMs > this.targetLevelMs + TARGET_LEVEL_WINDOW_MS / 2;
	}
}

export const createDecisionLogic = ((config: NetEqControllerConfig, delayManager?: Partial<DelayManagerConfig>) =>
	new DecisionLogic({
		clock: config.clock,
		allowTimeStretching: config.allowTimeStretching,
		enableRtxHandling: config.enableRtxHandling,
		maxPacketsInBuffer: config.maxPacketsInBuffer,
		baseMinDelayMs: config.baseMinDelayMs,
		...(delayManager ? { delayManager } : {}),
	})) satisfies NetEqControllerFactory;
