// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/neteq_impl.cc.

import { Accelerate } from "./accelerate.ts";
import type { AudioDecoder, SpeechType } from "./audio-decoder.ts";
import { AudioMultiVector, MAX_NUMBER_OF_AUDIO_CHANNELS } from "./audio-multi-vector.ts";
import { BackgroundNoise } from "./background-noise.ts";
import type { Clock } from "./clock.ts";
import { createDecisionLogic } from "./decision-logic.ts";
import { DecoderDatabase, type DecoderInfo, type DecoderSpec } from "./decoder-database.ts";
import type { DelayManagerConfig } from "./delay-manager.ts";
import { Expand } from "./expand.ts";
import { Merge } from "./merge.ts";
import type {
	Mode,
	NetEqController,
	NetEqControllerFactory,
	NetEqOperation,
	NetEqStatus,
	PacketArrivedInfo,
} from "./neteq-controller.ts";
import { Normal } from "./normal.ts";
import { Packet } from "./packet.ts";
import { PacketBuffer, type SmartFlushingConfig } from "./packet-buffer.ts";
import { PreemptiveExpand } from "./preemptive-expand.ts";
import { RandomVector } from "./random-vector.ts";
import { SAMPLE_RATES } from "./sample-rate.ts";
import {
	type NetEqLifetimeStatistics,
	type NetEqNetworkStatistics,
	type NetEqOperationsAndState,
	StatisticsCalculator,
} from "./statistics-calculator.ts";
import { SyncBuffer } from "./sync-buffer.ts";
import { type Stopwatch, TickTimer } from "./tick-timer.ts";

// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/neteq_impl.h#205
const OUTPUT_SIZE_MS = 10;
const MAX_FRAME_SIZE = 120 * 48;
const SYNC_BUFFER_SIZE = MAX_FRAME_SIZE + 60 * 48;
// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/api/audio/audio_frame.h#71
const MAX_DATA_SIZE_SAMPLES = 7680;

const OK = 0;
const FAIL = -1;
export const NETEQ_OTHER_ERROR = 1;
const INVALID_OPERATION = 5;
const DECODER_NOT_FOUND = 7;
const DECODED_TOO_MUCH = 12;
const SAMPLE_UNDERRUN = 14;
const DECODER_ERROR_CODE = 15;
const OTHER_DECODER_ERROR = 16;
const PACKET_BUFFER_CORRUPTION = 18;
const ACCELERATE_ERROR = 9;
const PREEMPTIVE_EXPAND_ERROR = 10;

export const OUTPUT_SPEECH_TYPES = ["normalSpeech", "plc", "cng", "plcCng", "undefined", "codecPlc"] as const;
export type OutputSpeechType = (typeof OUTPUT_SPEECH_TYPES)[number];

export interface AudioFrame {
	// The first samplesPerChannel * numChannels entries hold interleaved PCM.
	data: Int16Array;
	samplesPerChannel: number;
	numChannels: number;
	sampleRateHz: number;
	speechType: OutputSpeechType;
	muted: boolean;
	// RTP timestamp of the first sample, or zero before the first packet.
	timestamp: number;
}

export function createAudioFrame(): AudioFrame {
	return {
		data: new Int16Array(MAX_DATA_SIZE_SAMPLES),
		samplesPerChannel: 0,
		numChannels: 1,
		sampleRateHz: 0,
		speechType: "undefined",
		muted: true,
		timestamp: 0,
	};
}

export interface RtpHeader {
	payloadType: number;
	sequenceNumber: number;
	timestamp: number;
}

export type ExpandFactory = (
	backgroundNoise: BackgroundNoise,
	syncBuffer: SyncBuffer,
	randomVector: RandomVector,
	statistics: StatisticsCalculator,
	fsHz: number,
	numChannels: number,
) => Expand;
export type AccelerateFactory = (fsHz: number, numChannels: number, backgroundNoise: BackgroundNoise) => Accelerate;
export type PreemptiveExpandFactory = (
	fsHz: number,
	numChannels: number,
	backgroundNoise: BackgroundNoise,
	overlapSamples: number,
) => PreemptiveExpand;

export interface NetEqOptions {
	// Initial sample rate. The first packet sets the decoder's rate.
	sampleRateHz?: number;
	maxPacketsInBuffer?: number;
	maxDelayMs?: number;
	minDelayMs?: number;
	enableFastAccelerate?: boolean;
	enableMutedState?: boolean;
	enableRtxHandling?: boolean;
	noTimeStretching?: boolean;
	controller?: NetEqControllerFactory;
	delayManager?: Partial<DelayManagerConfig>;
	smartFlushing?: SmartFlushingConfig;
	expand?: ExpandFactory;
	accelerate?: AccelerateFactory;
	preemptiveExpand?: PreemptiveExpandFactory;
	// Packet arrival time in milliseconds. The default clock advances once per 10 ms playout block.
	clock?: Clock;
}

interface DecodedAudio {
	length: number;
	speechType: SpeechType;
	returnValue: number;
}

export class NetEq<P = Uint8Array> {
	readonly #tickTimer = new TickTimer();
	readonly #decoderDatabase = new DecoderDatabase<P>();
	readonly #packetBuffer: PacketBuffer;
	readonly #expandFactory: ExpandFactory;
	readonly #accelerateFactory: AccelerateFactory;
	readonly #preemptiveExpandFactory: PreemptiveExpandFactory;
	readonly #stats = new StatisticsCalculator(this.#tickTimer);
	#backgroundNoise!: BackgroundNoise;
	readonly #controller: NetEqController;
	#algorithmBuffer!: AudioMultiVector;
	#syncBuffer!: SyncBuffer;
	#expand!: Expand;
	#normal!: Normal;
	#merge!: Merge;
	#accelerate!: Accelerate;
	#preemptiveExpand!: PreemptiveExpand;
	readonly #randomVector = new RandomVector();
	#fsHz: number;
	#lastOutputSampleRateHz: number;
	#outputSizeSamples: number;
	#decoderFrameLength: number;
	#lastMode: Mode = "normal";
	#lastOperation: NetEqOperation = "undefined";
	#lastDecodedType: SpeechType | undefined;
	#decodedBuffer = new Int16Array(MAX_FRAME_SIZE);
	#playoutTimestamp: number | undefined;
	#newCodec = false;
	#timestamp = 0;
	#resetDecoder = false;
	#currentRtpPayloadType: number | undefined;
	#firstPacket = true;
	#enableFastAccelerate: boolean;
	readonly #enableMutedState: boolean;
	#generatedNoiseStopwatch: Stopwatch | undefined;

	constructor(options: NetEqOptions = {}) {
		const maxPacketsInBuffer = options.maxPacketsInBuffer ?? 200;
		const minDelayMs = options.minDelayMs ?? 0;
		this.#packetBuffer = new PacketBuffer(maxPacketsInBuffer, this.#tickTimer, this.#stats, options.smartFlushing);
		const clock = options.clock ?? { now: this.#tickTimer.now.bind(this.#tickTimer) };
		const controllerFactory = options.controller ?? createDecisionLogic;
		this.#controller = controllerFactory(
			{
				allowTimeStretching: !options.noTimeStretching,
				enableRtxHandling: options.enableRtxHandling ?? false,
				maxPacketsInBuffer,
				baseMinDelayMs: minDelayMs,
				clock,
			},
			options.delayManager,
		);
		this.#expandFactory = options.expand ?? ((...args) => new Expand(...args));
		this.#accelerateFactory = options.accelerate ?? ((...args) => new Accelerate(...args));
		this.#preemptiveExpandFactory = options.preemptiveExpand ?? ((...args) => new PreemptiveExpand(...args));
		this.#enableFastAccelerate = options.enableFastAccelerate ?? false;
		this.#enableMutedState = options.enableMutedState ?? false;

		const requestedRate = options.sampleRateHz ?? 48000;
		const fs = SAMPLE_RATES.includes(requestedRate) ? requestedRate : 8000;
		this.#controller.setMaximumDelay(options.maxDelayMs ?? 0);
		this.#fsHz = fs;
		this.#lastOutputSampleRateHz = fs;
		this.#outputSizeSamples = (OUTPUT_SIZE_MS * fs) / 1000;
		this.#controller.setSampleRate(this.#fsHz, this.#outputSizeSamples);
		this.#decoderFrameLength = 2 * this.#outputSizeSamples;
		this.#setSampleRateAndChannels(fs, 1);
	}

	registerPayloadType(payloadType: number, spec: DecoderSpec<P>) {
		return this.#decoderDatabase.registerPayload(payloadType, spec);
	}

	removePayloadType(payloadType: number) {
		this.#decoderDatabase.remove(payloadType);
		this.#packetBuffer.discardPacketsWithPayloadType(payloadType);
		return OK;
	}

	removeAllPayloadTypes() {
		this.#decoderDatabase.removeAll();
	}

	insertPacket(header: RtpHeader, payload: P): number {
		this.#stats.receivedPacket();
		const payloadType = header.payloadType;
		const sequenceNumber = header.sequenceNumber & 0xffff;
		const rtpTimestamp = header.timestamp >>> 0;

		let updateSampleRateAndChannels = this.#firstPacket;
		if (updateSampleRateAndChannels) {
			this.#packetBuffer.flush();
			this.#syncBuffer.endTimestamp = rtpTimestamp;
			this.#playoutTimestamp = undefined;
			this.#timestamp = rtpTimestamp;
		}

		const info = this.#decoderDatabase.getDecoderInfo(payloadType);
		if (!info) {
			return FAIL;
		}
		const packets: Packet[] = [];
		let secondaryPackets = 0;
		for (const result of info.decoder.parsePayload(payload, rtpTimestamp)) {
			const packet = new Packet();
			packet.sequenceNumber = sequenceNumber;
			packet.payloadType = payloadType;
			packet.timestamp = result.timestamp >>> 0;
			packet.priority = { codecLevel: result.priority, redLevel: 0 };
			packet.frame = result.frame;
			if (packet.priority.codecLevel !== 0) {
				secondaryPackets++;
			}
			packets.push(packet);
		}
		if (secondaryPackets > 0) {
			this.#stats.secondaryPacketsReceived(secondaryPackets);
		}

		const targetLevelMs = this.#controller.targetLevelMs;
		for (const packet of packets) {
			const arrived = this.#toPacketArrivedInfo(packet);
			if (this.#maybeChangePayloadType(packet.payloadType)) {
				this.#packetBuffer.flush();
				this.#newCodec = true;
				updateSampleRateAndChannels = true;
				arrived.bufferFlush = true;
			}
			const returnValue = this.#packetBuffer.insertPacket(
				packet,
				this.#decoderFrameLength,
				this.#lastOutputSampleRateHz,
				targetLevelMs,
			);
			if (returnValue === PacketBuffer.FLUSHED) {
				this.#newCodec = true;
				updateSampleRateAndChannels = true;
				arrived.bufferFlush = true;
			} else if (returnValue === PacketBuffer.PARTIAL_FLUSH) {
				const nextPacket = this.#packetBuffer.peekNextPacket();
				if (nextPacket) {
					this.#timestamp = nextPacket.timestamp;
					this.#syncBuffer.increaseEndTimestamp((this.#timestamp - this.#syncBuffer.endTimestamp) >>> 0);
				}
				arrived.bufferFlush = true;
			} else if (returnValue !== PacketBuffer.OK) {
				return FAIL;
			}
			const shouldUpdateStats = !this.#newCodec;
			const relativeDelay = this.#controller.packetArrived(this.#fsHz, shouldUpdateStats, arrived);
			if (relativeDelay !== undefined) {
				this.#stats.relativePacketArrivalDelay(relativeDelay);
			}
		}

		if (this.#firstPacket) {
			this.#firstPacket = false;
			this.#newCodec = true;
		}

		const nextPacket = updateSampleRateAndChannels ? this.#packetBuffer.peekNextPacket() : undefined;
		if (nextPacket) {
			const decoderInfo = this.#decoderDatabase.getDecoderInfo(nextPacket.payloadType);
			if (decoderInfo) {
				this.#applyDecoderFormat(decoderInfo);
			}
		}
		return OK;
	}

	// Writes a 10 ms frame. A decode error can return -1 even when the frame contains playable audio.
	getAudio(frame: AudioFrame, actionOverride?: NetEqOperation): number {
		if (this.#getAudioInternal(frame, actionOverride) !== 0) {
			return FAIL;
		}
		this.#stats.increaseCounter(this.#outputSizeSamples, this.#fsHz);
		frame.speechType = this.#lastOutputType();
		this.#lastOutputSampleRateHz = frame.sampleRateHz;
		return OK;
	}

	setMinimumDelay(delayMs: number) {
		return delayMs >= 0 && delayMs <= 10000 && this.#controller.setMinimumDelay(delayMs);
	}

	setMaximumDelay(delayMs: number) {
		return delayMs >= 0 && delayMs <= 10000 && this.#controller.setMaximumDelay(delayMs);
	}

	setBaseMinimumDelayMs(delayMs: number) {
		return delayMs >= 0 && delayMs <= 10000 && this.#controller.setBaseMinimumDelay(delayMs);
	}

	get baseMinimumDelayMs() {
		return this.#controller.getBaseMinimumDelay();
	}

	get targetDelayMs() {
		return this.#controller.targetLevelMs;
	}

	get filteredCurrentDelayMs() {
		const delaySamples = this.#controller.filteredBufferLevel + this.#syncBuffer.futureLength;
		return Math.trunc(delaySamples / (this.#fsHz / 1000));
	}

	// Reading the rates starts a new measurement interval.
	networkStatistics(): NetEqNetworkStatistics {
		const stats = this.currentNetworkStatistics();
		this.#stats.getNetworkStatistics(this.#decoderFrameLength, stats);
		return stats;
	}

	currentNetworkStatistics(): NetEqNetworkStatistics {
		const stats = StatisticsCalculator.emptyNetworkStatistics();
		stats.currentBufferSizeMs = this.#currentBufferSizeMs & 0xffff;
		stats.preferredBufferSizeMs = this.#controller.targetLevelMs;
		stats.jitterPeaksFound = Number(this.#controller.peakFound);
		return stats;
	}

	get lifetimeStatistics(): NetEqLifetimeStatistics {
		return this.#stats.getLifetimeStatistics();
	}

	get operationsAndState(): NetEqOperationsAndState {
		const result = this.#stats.getOperationsAndState();
		result.currentBufferSizeMs = this.#currentBufferSizeMs;
		result.currentFrameSizeMs = Math.trunc((this.#decoderFrameLength * 1000) / this.#fsHz);
		result.nextPacketAvailable = this.#packetBuffer.peekNextPacket()?.timestamp === this.#syncBuffer.endTimestamp;
		return result;
	}

	// End of the last playout block in RTP samples. Undefined before the first packet and during comfort noise.
	get playoutTimestamp(): number | undefined {
		if (this.#firstPacket || this.#lastMode === "rfc3389Cng" || this.#lastMode === "codecInternalCng") {
			return undefined;
		}
		return this.#playoutTimestamp;
	}

	get lastOutputSampleRateHz() {
		return this.#lastOutputSampleRateHz;
	}

	flushBuffers() {
		this.#packetBuffer.flush();
		this.#syncBuffer.flush();
		this.#syncBuffer.nextIndex = this.#syncBuffer.nextIndex - this.#expand.overlapLength;
		this.#firstPacket = true;
		this.#playoutTimestamp = undefined;
	}

	get syncBufferSizeMs() {
		return Math.trunc(this.#syncBuffer.futureLength / (this.#fsHz / 1000));
	}

	missingFrameOffsets(
		timestamp: number,
		frameSamples: number,
		redundancy: number,
		age = (back: number) => back * frameSamples,
	) {
		const pendingSamples = this.#firstPacket ? 0 : (timestamp - this.#syncBuffer.endTimestamp) | 0;
		// Rounding the endpoints of a fractional period can shift a boundary by one sample.
		let lookback = Math.min(redundancy, Math.ceil(pendingSamples / frameSamples));
		if (lookback > 0 && age(lookback) > pendingSamples) {
			lookback--;
		}
		return this.#packetBuffer.missingFrameOffsets(timestamp, frameSamples, lookback, age);
	}

	get lastOperation(): NetEqOperation {
		return this.#lastOperation;
	}

	setMaximumBufferPackets(maxPackets: number) {
		this.#packetBuffer.setMaxNumberOfPackets(maxPackets);
	}

	setFastAccelerate(enable: boolean) {
		this.#enableFastAccelerate = enable;
	}

	#maybeChangePayloadType(payloadType: number) {
		const changed = this.#currentRtpPayloadType !== undefined && this.#currentRtpPayloadType !== payloadType;
		this.#currentRtpPayloadType = payloadType;
		return changed;
	}

	get #currentBufferSizeMs() {
		const samples = this.#packetBuffer.numSamplesInBuffer(this.#decoderFrameLength) + this.#syncBuffer.futureLength;
		return Math.trunc((samples * 1000) / this.#fsHz);
	}

	#applyDecoderFormat(info: DecoderInfo<P>) {
		const channels = info.decoder.channels;
		if (info.sampleRateHz !== this.#fsHz || channels !== this.#algorithmBuffer.channels) {
			this.#setSampleRateAndChannels(info.sampleRateHz, channels);
		}
	}

	#getAudioInternal(frame: AudioFrame, actionOverride: NetEqOperation | undefined): number {
		const packetList: Packet[] = [];
		this.#tickTimer.increment();

		if (this.#enableMutedState && this.#expand.muted && this.#packetBuffer.empty) {
			this.#playoutTimestamp = ((this.#playoutTimestamp ?? this.#timestamp) + this.#outputSizeSamples) >>> 0;
			frame.sampleRateHz = this.#fsHz;
			frame.samplesPerChannel = this.#outputSizeSamples;
			frame.numChannels = this.#syncBuffer.channels;
			frame.speechType = "undefined";
			frame.muted = true;
			frame.data.fill(0, 0, this.#outputSizeSamples * frame.numChannels);
			frame.timestamp = this.#firstPacket ? 0 : (this.#playoutTimestamp - frame.samplesPerChannel) >>> 0;
			this.#stats.expandedNoiseSamples(this.#outputSizeSamples, false);
			this.#controller.notifyMutedState();
			return 0;
		}
		const decision = this.#getDecision(packetList, actionOverride);
		if (decision.returnValue !== 0) {
			this.#lastMode = "error";
			return decision.returnValue;
		}
		let returnValue = 0;
		const { operation, length, speechType, returnValue: decodeStatus } = this.#decode(packetList, decision.operation);
		if (length > 0) {
			this.#lastDecodedType = speechType;
		}

		const codecInternalSidFrame = speechType === "comfortNoise" && packetList.length > 0;
		if (codecInternalSidFrame) {
			this.#generatedNoiseStopwatch = this.#tickTimer.getNewStopwatch();
		}

		this.#algorithmBuffer.clear();
		switch (operation) {
			case "normal": {
				this.#doNormal(this.#decodedBuffer, length, speechType);
				if (length > 0) {
					this.#stats.decodedOutputPlayed();
				}
				break;
			}
			case "merge": {
				this.#doMerge(this.#decodedBuffer, length, speechType);
				break;
			}
			case "expand": {
				const available = this.#syncBuffer.futureLength - this.#expand.overlapLength;
				returnValue = this.#conceal(this.#outputSizeSamples - available);
				break;
			}
			case "accelerate":
			case "fastAccelerate": {
				const fastAccelerate = this.#enableFastAccelerate && operation === "fastAccelerate";
				returnValue = this.#doAccelerate(this.#decodedBuffer, length, speechType, fastAccelerate);
				break;
			}
			case "preemptiveExpand": {
				returnValue = this.#doPreemptiveExpand(this.#decodedBuffer, length, speechType);
				break;
			}
			case "codecInternalCng": {
				this.#doCodecInternalCng(this.#decodedBuffer, length);
				break;
			}
			case "rfc3389Cng":
			case "rfc3389CngNoPacket":
			case "dtmf":
				throw new Error(`NetEq operation ${operation} is not supported`);
			case "undefined": {
				this.#lastMode = "error";
				return INVALID_OPERATION;
			}
		}
		this.#lastOperation = operation;
		if (returnValue < 0) {
			return returnValue;
		}

		this.#syncBuffer.pushBack(this.#algorithmBuffer);

		frame.speechType = "undefined";
		frame.timestamp = 0;
		frame.muted = false;
		frame.sampleRateHz = this.#fsHz;
		frame.samplesPerChannel = this.#outputSizeSamples;
		frame.numChannels = this.#syncBuffer.channels;
		const gotAudio = this.#syncBuffer.getNextAudioInterleaved(this.#outputSizeSamples, frame.data);

		if (this.#syncBuffer.futureLength < this.#expand.overlapLength) {
			const missingLookaheadSamples = this.#expand.overlapLength - this.#syncBuffer.futureLength;
			this.#syncBuffer.nextIndex = this.#syncBuffer.nextIndex - missingLookaheadSamples;
		}

		if (!gotAudio) {
			frame.muted = true;
			frame.data.fill(0, 0, this.#outputSizeSamples * frame.numChannels);
			return SAMPLE_UNDERRUN;
		}

		const lastMode = this.#lastMode;
		if (
			lastMode === "normal" ||
			lastMode === "accelerateFail" ||
			lastMode === "preemptiveExpandFail" ||
			lastMode === "rfc3389Cng" ||
			lastMode === "codecInternalCng"
		) {
			this.#backgroundNoise.update(this.#syncBuffer);
		}

		if (lastMode !== "expand" && lastMode !== "codecPlc") {
			const tempTimestamp = (this.#syncBuffer.endTimestamp - this.#syncBuffer.futureLength) >>> 0;
			// Compare the signed distance so playout still advances across RTP timestamp wraparound.
			if (this.#playoutTimestamp === undefined || ((tempTimestamp - this.#playoutTimestamp) | 0) > 0) {
				this.#playoutTimestamp = tempTimestamp;
			}
		} else {
			this.#playoutTimestamp = ((this.#playoutTimestamp ?? this.#timestamp) + this.#outputSizeSamples) >>> 0;
		}
		frame.timestamp = this.#firstPacket ? 0 : (this.#playoutTimestamp - frame.samplesPerChannel) >>> 0;

		if (
			!(
				lastMode === "rfc3389Cng" ||
				lastMode === "codecInternalCng" ||
				lastMode === "expand" ||
				lastMode === "codecPlc"
			)
		) {
			this.#generatedNoiseStopwatch = undefined;
		}

		return decodeStatus || returnValue;
	}

	#getDecision(
		packetList: Packet[],
		actionOverride: NetEqOperation | undefined,
	): { operation: NetEqOperation; returnValue: number } {
		let endTimestamp = this.#syncBuffer.endTimestamp;
		if (!this.#newCodec) {
			const fiveSecondsSamples = 5 * this.#fsHz;
			this.#packetBuffer.discardOldPackets(endTimestamp, fiveSecondsSamples);
		}
		const packet = this.#packetBuffer.peekNextPacket();

		const samplesLeft = this.#syncBuffer.futureLength - this.#expand.overlapLength;
		if (
			this.#lastMode === "accelerateSuccess" ||
			this.#lastMode === "accelerateLowEnergy" ||
			this.#lastMode === "preemptiveExpandSuccess" ||
			this.#lastMode === "preemptiveExpandLowEnergy"
		) {
			this.#controller.addSampleMemory(-(samplesLeft + this.#outputSizeSamples));
		}

		const generatedNoiseSamples = this.#generatedNoiseStopwatch
			? this.#generatedNoiseStopwatch.elapsedTicks * this.#outputSizeSamples + this.#controller.noiseFastForward
			: 0;
		const status: NetEqStatus = {
			packetBufferInfo: {
				dtxOrCng: this.#packetBuffer.containsDtxOrCngPacket(this.#decoderDatabase),
				numSamples: this.#packetBuffer.numSamplesInBuffer(this.#decoderFrameLength),
				spanSamples: this.#packetBuffer.getSpanSamples(this.#decoderFrameLength, this.#lastOutputSampleRateHz, false),
				spanSamplesWaitTime: this.#packetBuffer.getSpanSamples(
					this.#decoderFrameLength,
					this.#lastOutputSampleRateHz,
					true,
				),
				numPackets: this.#packetBuffer.numPacketsInBuffer,
			},
			targetTimestamp: this.#syncBuffer.endTimestamp,
			expandMutefactor: this.#expand.muteFactor(0),
			lastPacketSamples: this.#decoderFrameLength,
			lastMode: this.#lastMode,
			playDtmf: false,
			generatedNoiseSamples,
			syncBufferSamples: this.#syncBuffer.futureLength,
			nextPacket: packet
				? {
						timestamp: packet.timestamp,
						isDtx: packet.frame?.isDtxPacket ?? false,
						isCng: this.#decoderDatabase.isComfortNoise(packet.payloadType),
					}
				: undefined,
		};
		const decision = this.#controller.getDecision(status);
		let operation = decision.operation;
		this.#resetDecoder ||= decision.resetDecoder;

		// During DTX the buffer level doesn't track playout delay.
		if (
			packet?.frame?.isDtxPacket &&
			(operation === "merge" ||
				operation === "accelerate" ||
				operation === "fastAccelerate" ||
				operation === "preemptiveExpand")
		) {
			operation = "normal";
		}

		if (actionOverride !== undefined) {
			operation = actionOverride;
		}
		if (
			samplesLeft >= this.#outputSizeSamples &&
			operation !== "merge" &&
			operation !== "accelerate" &&
			operation !== "fastAccelerate" &&
			operation !== "preemptiveExpand"
		) {
			return { operation: "normal", returnValue: 0 };
		}

		this.#controller.expandDecision(operation);
		if (this.#lastMode === "codecPlc" && operation !== "expand") {
			this.#stats.endExpandEvent(this.#fsHz);
		}

		if (this.#newCodec || operation === "undefined") {
			if (!packet) {
				return { operation, returnValue: -1 };
			}
			this.#timestamp = packet.timestamp;
			if (operation !== "rfc3389Cng") {
				operation = "normal";
			}
			this.#syncBuffer.increaseEndTimestamp((this.#timestamp - endTimestamp) >>> 0);
			endTimestamp = this.#timestamp;
			this.#newCodec = false;
			this.#controller.softReset();
			this.#stats.resetMcu();
		}

		let requiredSamples = this.#outputSizeSamples;
		const samples10Ms = this.#outputSizeSamples;
		const samples20Ms = 2 * samples10Ms;
		const samples30Ms = 3 * samples10Ms;

		switch (operation) {
			case "expand": {
				this.#timestamp = endTimestamp;
				return { operation, returnValue: 0 };
			}
			case "rfc3389CngNoPacket":
			case "codecInternalCng": {
				return { operation, returnValue: 0 };
			}
			case "dtmf": {
				throw new Error("NetEq operation dtmf is not supported");
			}
			case "accelerate":
			case "fastAccelerate": {
				if (samplesLeft >= samples30Ms) {
					this.#controller.sampleMemory = samplesLeft;
					this.#controller.prevTimeScale = true;
					return { operation, returnValue: 0 };
				}
				if (samplesLeft >= samples10Ms && this.#decoderFrameLength >= samples30Ms) {
					return { operation: "normal", returnValue: 0 };
				}
				if (samplesLeft < samples20Ms && this.#decoderFrameLength < samples30Ms) {
					requiredSamples = 2 * this.#outputSizeSamples;
					operation = "normal";
				}
				break;
			}
			case "preemptiveExpand": {
				if (samplesLeft >= samples30Ms || (samplesLeft >= samples10Ms && this.#decoderFrameLength >= samples30Ms)) {
					this.#controller.sampleMemory = samplesLeft;
					this.#controller.prevTimeScale = true;
					return { operation, returnValue: 0 };
				}
				if (samplesLeft < samples20Ms && this.#decoderFrameLength < samples30Ms) {
					requiredSamples = 2 * this.#outputSizeSamples;
				}
				break;
			}
			case "merge": {
				requiredSamples = Math.max(this.#merge.requiredFutureSamples(), requiredSamples);
				break;
			}
			default:
				break;
		}

		let extractedSamples = 0;
		if (packet) {
			this.#syncBuffer.increaseEndTimestamp((packet.timestamp - endTimestamp) >>> 0);
			extractedSamples = this.#extractPackets(requiredSamples, packetList);
			if (extractedSamples < 0) {
				return { operation, returnValue: PACKET_BUFFER_CORRUPTION };
			}
		}

		if (operation === "accelerate" || operation === "fastAccelerate" || operation === "preemptiveExpand") {
			this.#controller.sampleMemory = samplesLeft + extractedSamples;
			this.#controller.prevTimeScale = true;
		}

		if (operation === "accelerate" || operation === "fastAccelerate") {
			if (extractedSamples + samplesLeft < samples30Ms) {
				operation = "normal";
			}
		}

		this.#timestamp = this.#syncBuffer.endTimestamp;
		return { operation, returnValue: 0 };
	}

	#decode(packetList: readonly Packet[], operation: NetEqOperation): DecodedAudio & { operation: NetEqOperation } {
		let decoder = this.#decoderDatabase.activeDecoder;

		const first = packetList[0];
		if (first) {
			const info = this.#decoderDatabase.getDecoderInfo(first.payloadType);
			if (!info) {
				return { operation, length: 0, speechType: "speech", returnValue: DECODER_NOT_FOUND };
			}
			if (!info.isComfortNoise) {
				decoder = info.decoder;
				if (this.#decoderDatabase.setActiveDecoder(first.payloadType)) {
					this.#applyDecoderFormat(info);
					this.#syncBuffer.endTimestamp = this.#timestamp;
					this.#playoutTimestamp = this.#timestamp;
				}
			}
		}

		if (this.#resetDecoder) {
			decoder?.reset();
			this.#resetDecoder = false;
		}

		if (operation === "merge" && decoder?.hasDecodePlc && decoder.decodePlc) {
			decoder.decodePlc(1, this.#decodedBuffer);
		}

		if (operation !== "codecInternalCng") {
			return this.#decodePackets(packetList, decoder, operation);
		}

		const cng = this.#decodeCng(decoder);
		if (cng.length < 0) {
			this.#syncBuffer.increaseEndTimestamp(this.#decoderFrameLength);
			return { operation: "expand", length: 0, speechType: cng.speechType, returnValue: this.#decoderError(decoder) };
		}
		if (cng.speechType !== "comfortNoise") {
			this.#syncBuffer.increaseEndTimestamp(Math.trunc(cng.length / this.#syncBuffer.channels));
		}
		return { operation, ...cng };
	}

	#decodeCng(decoder: AudioDecoder<P> | undefined): DecodedAudio {
		let speechType: SpeechType = "speech";
		if (!decoder) {
			return { length: -1, speechType, returnValue: 0 };
		}
		let decodedLength = 0;
		const requiredSamples = this.#outputSizeSamples * decoder.channels;
		while (decodedLength < requiredSamples) {
			const result = decoder.decodeWithoutPacket?.(this.#decodedBuffer.subarray(decodedLength));
			if (!result || result.numDecodedSamples <= 0) {
				return { length: -1, speechType: result?.speechType ?? speechType, returnValue: OK };
			}
			speechType = result.speechType;
			decodedLength += result.numDecodedSamples;
			if (decodedLength > this.#decodedBuffer.length) {
				return { length: decodedLength, speechType, returnValue: DECODED_TOO_MUCH };
			}
		}
		this.#stats.generatedNoiseSamples(decodedLength);
		return { length: decodedLength, speechType, returnValue: 0 };
	}

	#decoderError(decoder: AudioDecoder<P> | undefined) {
		return decoder?.errorCode?.() ? DECODER_ERROR_CODE : OTHER_DECODER_ERROR;
	}

	#decodePackets(packetList: readonly Packet[], decoder: AudioDecoder<P> | undefined, operation: NetEqOperation) {
		const channels = this.#syncBuffer.channels;
		const frameCapacity = MAX_FRAME_SIZE * channels;
		let length = 0;
		let speechType: SpeechType = "speech";
		let returnValue = OK;
		for (const packet of packetList) {
			if (this.#decoderDatabase.isComfortNoise(packet.payloadType)) {
				break;
			}
			if (length + frameCapacity > this.#decodedBuffer.length) {
				const batch = new Int16Array(Math.max(length + frameCapacity, 2 * this.#decodedBuffer.length));
				batch.set(this.#decodedBuffer.subarray(0, length));
				this.#decodedBuffer = batch;
			}
			const result = packet.frame?.decode(this.#decodedBuffer.subarray(length, length + frameCapacity));
			if (result) {
				if (result.numDecodedSamples > frameCapacity) {
					return { operation, length, speechType, returnValue: DECODED_TOO_MUCH };
				}
				speechType = result.speechType;
				if (result.numDecodedSamples > 0) {
					length += result.numDecodedSamples;
					this.#decoderFrameLength = Math.trunc(result.numDecodedSamples / channels);
					if (speechType !== "comfortNoise") {
						this.#syncBuffer.increaseEndTimestamp(this.#decoderFrameLength);
					}
				}
				continue;
			}

			// Commit the decoded prefix so concealment can use its audio history before the next frame is decoded.
			returnValue = this.#decoderError(decoder);
			if (length > 0) {
				this.#algorithmBuffer.clear();
				this.#doNormal(this.#decodedBuffer, length, speechType);
				this.#syncBuffer.pushBack(this.#algorithmBuffer);
				this.#lastDecodedType = speechType;
				this.#stats.decodedOutputPlayed();
				length = 0;
			}
			const missingSamples = packet.frame?.duration || this.#decoderFrameLength;
			const status = this.#conceal(missingSamples, missingSamples);
			if (status !== OK) {
				operation = "expand";
				return { operation, length, speechType, returnValue: status };
			}
			this.#syncBuffer.increaseEndTimestamp(missingSamples);
		}
		if (returnValue !== OK) {
			operation = length > 0 ? "normal" : "expand";
		}
		return { operation, length, speechType, returnValue };
	}

	#doNormal(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType) {
		this.#normal.process(decodedBuffer, decodedLength, this.#lastMode, this.#algorithmBuffer);
		if (decodedLength !== 0) {
			this.#lastMode = "normal";
		}
		if (speechType === "comfortNoise" || (this.#lastMode === "codecInternalCng" && decodedLength === 0)) {
			this.#lastMode = "codecInternalCng";
		}
	}

	#doMerge(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType) {
		const newLength = this.#merge.process(decodedBuffer, decodedLength, this.#algorithmBuffer);
		const expandLengthCorrection = newLength - Math.trunc(decodedLength / this.#algorithmBuffer.channels);
		if (this.#expand.muted || this.#lastDecodedType === "comfortNoise") {
			this.#stats.expandedNoiseSamplesCorrection(expandLengthCorrection);
		} else {
			this.#stats.expandedVoiceSamplesCorrection(expandLengthCorrection);
		}
		this.#lastMode = "merge";
		if (speechType === "comfortNoise") {
			this.#lastMode = "codecInternalCng";
		}
		this.#expand.reset();
	}

	#conceal(minSamples: number, maxSamples = Infinity) {
		if (minSamples <= 0) {
			return OK;
		}
		if (this.#currentRtpPayloadType !== undefined && this.#doCodecPlc(minSamples, maxSamples)) {
			return OK;
		}
		return this.#doExpand(minSamples, maxSamples);
	}

	#doCodecPlc(requestedSamplesPerChannel: number, maxSamples: number) {
		const decoder = this.#decoderDatabase.activeDecoder;
		if (!decoder?.generatePlc) {
			return false;
		}
		const channels = this.#algorithmBuffer.channels;
		const concealment = decoder.generatePlc(requestedSamplesPerChannel);
		if (!concealment || concealment.length === 0) {
			return false;
		}
		if (concealment.length < requestedSamplesPerChannel * channels) {
			throw new RangeError("Codec concealment returned less audio than was asked for");
		}
		const sampleLimit = maxSamples * channels;
		const samples = concealment.length > sampleLimit ? concealment.subarray(0, sampleLimit) : concealment;
		this.#syncBuffer.pushBackInterleaved(samples);
		const concealedSamplesPerChannel = Math.trunc(samples.length / channels);
		const isNewConcealmentEvent = this.#lastMode !== "codecPlc";
		if (samples.every((sample) => sample === 0)) {
			this.#stats.expandedNoiseSamples(concealedSamplesPerChannel, isNewConcealmentEvent);
		} else {
			this.#stats.expandedVoiceSamples(concealedSamplesPerChannel, isNewConcealmentEvent);
		}
		this.#lastMode = "codecPlc";
		this.#generatedNoiseStopwatch ??= this.#tickTimer.getNewStopwatch();
		return true;
	}

	#doExpand(minSamples: number, maxSamples: number) {
		let generated = 0;
		while (generated < minSamples) {
			this.#algorithmBuffer.clear();
			const returnValue = this.#expand.process(this.#algorithmBuffer);
			if (returnValue < 0 || this.#algorithmBuffer.empty) {
				return returnValue < 0 ? returnValue : SAMPLE_UNDERRUN;
			}
			const excess = generated + this.#algorithmBuffer.size - maxSamples;
			if (excess > 0) {
				this.#algorithmBuffer.popBack(excess);
			}
			const length = this.#algorithmBuffer.size;
			const isNewConcealmentEvent = this.#lastMode !== "expand";
			if (this.#expand.muted || this.#lastDecodedType === "comfortNoise") {
				this.#stats.expandedNoiseSamples(length, isNewConcealmentEvent);
			} else {
				this.#stats.expandedVoiceSamples(length, isNewConcealmentEvent);
			}
			this.#lastMode = "expand";
			this.#syncBuffer.pushBack(this.#algorithmBuffer);
			generated += length;
			this.#algorithmBuffer.clear();
		}
		this.#generatedNoiseStopwatch ??= this.#tickTimer.getNewStopwatch();
		return 0;
	}

	#prepareTimeStretchInput(decodedBuffer: Int16Array, decodedLength: number) {
		const channels = this.#algorithmBuffer.channels;
		const samples30Ms = 3 * this.#outputSizeSamples;
		const samplesPerChannel = Math.trunc(decodedLength / channels);
		if (samplesPerChannel >= samples30Ms) {
			return { length: decodedLength, borrowedSamplesPerChannel: 0 };
		}
		const borrowedSamplesPerChannel = samples30Ms - samplesPerChannel;
		decodedBuffer.copyWithin(borrowedSamplesPerChannel * channels, 0, decodedLength);
		this.#syncBuffer.readInterleavedFromEnd(borrowedSamplesPerChannel, decodedBuffer);
		return { length: samples30Ms * channels, borrowedSamplesPerChannel };
	}

	#doAccelerate(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType, fastAccelerate: boolean) {
		const numChannels = this.#algorithmBuffer.channels;
		const { length, borrowedSamplesPerChannel } = this.#prepareTimeStretchInput(decodedBuffer, decodedLength);

		const { returnCode } = this.#accelerate.process(decodedBuffer, length, fastAccelerate, this.#algorithmBuffer);
		switch (returnCode) {
			case "success":
				this.#lastMode = "accelerateSuccess";
				break;
			case "successLowEnergy":
				this.#lastMode = "accelerateLowEnergy";
				break;
			case "noStretch":
				this.#lastMode = "accelerateFail";
				break;
			case "error":
				this.#lastMode = "accelerateFail";
				return ACCELERATE_ERROR;
		}
		this.#stats.acceleratedSamples(Math.max(0, length / numChannels - this.#algorithmBuffer.size));

		if (borrowedSamplesPerChannel > 0) {
			const algorithmLength = this.#algorithmBuffer.size;
			if (algorithmLength < borrowedSamplesPerChannel) {
				this.#syncBuffer.replaceAtIndex(this.#algorithmBuffer, this.#syncBuffer.size - borrowedSamplesPerChannel);
				this.#syncBuffer.pushFrontZeros(borrowedSamplesPerChannel - algorithmLength);
				this.#algorithmBuffer.popFront(algorithmLength);
			} else {
				this.#syncBuffer.replaceAtIndex(
					this.#algorithmBuffer,
					borrowedSamplesPerChannel,
					this.#syncBuffer.size - borrowedSamplesPerChannel,
				);
				this.#algorithmBuffer.popFront(borrowedSamplesPerChannel);
			}
		}

		if (speechType === "comfortNoise") {
			this.#lastMode = "codecInternalCng";
		}
		this.#expand.reset();
		return 0;
	}

	#doPreemptiveExpand(decodedBuffer: Int16Array, decodedLength: number, speechType: SpeechType) {
		const { length, borrowedSamplesPerChannel } = this.#prepareTimeStretchInput(decodedBuffer, decodedLength);
		const oldBorrowedSamplesPerChannel = Math.max(0, borrowedSamplesPerChannel - this.#syncBuffer.futureLength);
		const result = this.#preemptiveExpand.process(
			decodedBuffer,
			length,
			oldBorrowedSamplesPerChannel,
			this.#algorithmBuffer,
		);
		this.#stats.preemptiveExpandedSamples(result.lengthChange);
		switch (result.returnCode) {
			case "success":
				this.#lastMode = "preemptiveExpandSuccess";
				break;
			case "successLowEnergy":
				this.#lastMode = "preemptiveExpandLowEnergy";
				break;
			case "noStretch":
				this.#lastMode = "preemptiveExpandFail";
				break;
			case "error":
				this.#lastMode = "preemptiveExpandFail";
				return PREEMPTIVE_EXPAND_ERROR;
		}

		if (borrowedSamplesPerChannel > 0) {
			this.#syncBuffer.replaceAtIndex(
				this.#algorithmBuffer,
				borrowedSamplesPerChannel,
				this.#syncBuffer.size - borrowedSamplesPerChannel,
			);
			this.#algorithmBuffer.popFront(borrowedSamplesPerChannel);
		}

		if (speechType === "comfortNoise") {
			this.#lastMode = "codecInternalCng";
		}
		this.#expand.reset();
		return 0;
	}

	#doCodecInternalCng(decodedBuffer: Int16Array, decodedLength: number) {
		this.#normal.process(decodedBuffer, decodedLength, this.#lastMode, this.#algorithmBuffer);
		this.#lastMode = "codecInternalCng";
		this.#expand.reset();
	}

	#extractPackets(requiredSamples: number, packetList: Packet[]) {
		const firstTimestamp = this.#packetBuffer.peekNextPacket()?.timestamp;
		if (firstTimestamp === undefined) {
			return -1;
		}
		let extractedSamples = 0;

		do {
			const packet = this.#packetBuffer.getNextPacket();
			if (!packet) {
				return -1;
			}
			this.#timestamp = packet.timestamp;
			const waitingTimeMs = packet.waitingTime?.elapsedMs ?? 0;
			this.#stats.storeWaitingTime(waitingTimeMs);

			const hasCngPacket = this.#decoderDatabase.isComfortNoise(packet.payloadType);
			let packetDuration = 0;
			if (packet.frame) {
				packetDuration = packet.frame.duration;
				if (packet.priority.codecLevel > 0) {
					this.#stats.secondaryDecodedSamples(packetDuration);
				}
			}
			if (packetDuration === 0) {
				packetDuration = this.#decoderFrameLength;
			}
			extractedSamples = ((packet.timestamp - firstTimestamp) >>> 0) + packetDuration;

			this.#stats.jitterBufferDelay(
				packetDuration,
				waitingTimeMs,
				this.#controller.targetLevelMs,
				this.#controller.unlimitedTargetLevelMs,
				0,
			);

			packetList.push(packet);
			const nextPacket = this.#packetBuffer.peekNextPacket();
			if (
				hasCngPacket ||
				!nextPacket ||
				nextPacket.payloadType !== packet.payloadType ||
				nextPacket.timestamp !== (packet.timestamp + packetDuration) >>> 0
			) {
				break;
			}
		} while (extractedSamples < requiredSamples);

		if (extractedSamples > 0) {
			this.#packetBuffer.discardAllOldPackets(this.#timestamp);
		}
		return extractedSamples;
	}

	#setSampleRateAndChannels(fsHz: number, channels: number) {
		if (!SAMPLE_RATES.includes(fsHz)) {
			throw new RangeError(`NetEq can't run at ${fsHz} Hz`);
		}
		if (!Number.isInteger(channels) || channels < 1 || channels > MAX_NUMBER_OF_AUDIO_CHANNELS) {
			throw new RangeError(`NetEq can't play ${channels} channels`);
		}
		this.#outputSizeSamples = (OUTPUT_SIZE_MS * fsHz) / 1000;
		if (channels * this.#outputSizeSamples > MAX_DATA_SIZE_SAMPLES) {
			throw new RangeError("10 ms of this many channels does not fit in an audio frame");
		}
		this.#stats.endExpandEvent(this.#fsHz);
		this.#fsHz = fsHz;
		this.#decoderFrameLength = 3 * this.#outputSizeSamples;
		this.#lastMode = "normal";

		this.#algorithmBuffer = new AudioMultiVector(channels);
		this.#syncBuffer = new SyncBuffer(channels, (SYNC_BUFFER_SIZE * fsHz) / 8000);
		this.#backgroundNoise = new BackgroundNoise(channels);
		this.#randomVector.reset();
		this.#expand = this.#expandFactory(
			this.#backgroundNoise,
			this.#syncBuffer,
			this.#randomVector,
			this.#stats,
			fsHz,
			channels,
		);
		this.#merge = new Merge(fsHz, channels, this.#expand, this.#syncBuffer);
		this.#syncBuffer.nextIndex = this.#syncBuffer.nextIndex - this.#expand.overlapLength;

		this.#normal = new Normal(fsHz, this.#backgroundNoise, this.#expand, this.#stats);
		this.#accelerate = this.#accelerateFactory(fsHz, channels, this.#backgroundNoise);
		this.#preemptiveExpand = this.#preemptiveExpandFactory(
			fsHz,
			channels,
			this.#backgroundNoise,
			this.#expand.overlapLength,
		);

		if (this.#decodedBuffer.length < MAX_FRAME_SIZE * channels) {
			this.#decodedBuffer = new Int16Array(MAX_FRAME_SIZE * channels);
		}
		this.#controller.setSampleRate(this.#fsHz, this.#outputSizeSamples);
	}

	#lastOutputType(): OutputSpeechType {
		if (this.#lastMode === "codecInternalCng" || this.#lastMode === "rfc3389Cng") {
			return "cng";
		}
		if (this.#lastMode === "expand" && this.#expand.muteFactor(0) === 0) {
			return "plcCng";
		}
		if (this.#lastMode === "expand") {
			return "plc";
		}
		if (this.#lastMode === "codecPlc") {
			return "codecPlc";
		}
		return "normalSpeech";
	}

	#toPacketArrivedInfo(packet: Packet): PacketArrivedInfo {
		const decoderInfo = this.#decoderDatabase.getDecoderInfo(packet.payloadType);
		return {
			isCngOrDtmf: decoderInfo !== undefined && (decoderInfo.isComfortNoise || decoderInfo.isDtmf),
			packetLengthSamples: packet.frame?.duration ?? this.#decoderFrameLength,
			mainTimestamp: packet.timestamp,
			mainSequenceNumber: packet.sequenceNumber,
			isDtx: packet.frame?.isDtxPacket ?? false,
			bufferFlush: false,
		};
	}
}
