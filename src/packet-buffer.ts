// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/packet_buffer.cc.

import type { Packet } from "./packet.ts";
import type { TickTimer } from "./tick-timer.ts";

export interface SmartFlushingConfig {
	/** Minimum duration used to trigger and size a partial flush. */
	targetLevelThresholdMs: number;
	/** Multiplier applied to the larger of the target delay and the threshold. */
	targetLevelMultiplier: number;
}

// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/packet_buffer.h#29
export const SMART_FLUSHING_DEFAULTS: Readonly<SmartFlushingConfig> = {
	targetLevelThresholdMs: 600,
	targetLevelMultiplier: 1,
};

export interface PacketBufferStatistics {
	packetsDiscarded(numPackets: number): void;
	secondaryPacketsDiscarded(numPackets: number): void;
	flushedPacketBuffer(): void;
}

export interface ComfortNoiseLookup {
	isComfortNoise(rtpPayloadType: number): boolean;
}

export interface TimestampResult {
	returnCode: number;
	nextTimestamp?: number;
}

// Timestamps wrap at 2^32. At exactly half the range, the larger unsigned value wins.
export function isNewerTimestamp(timestamp: number, prevTimestamp: number) {
	const difference = (timestamp - prevTimestamp) >>> 0;
	if (difference === 0x80000000) {
		return timestamp > prevTimestamp;
	}
	return timestamp !== prevTimestamp && difference < 0x80000000;
}

export class PacketBuffer {
	static readonly OK = 0;
	static readonly FLUSHED = 1;
	static readonly PARTIAL_FLUSH = 2;
	static readonly NOT_FOUND = 3;
	static readonly BUFFER_EMPTY = 4;
	static readonly INVALID_PACKET = 5;
	static readonly INVALID_POINTER = 6;

	readonly #smartFlushingConfig: SmartFlushingConfig | undefined;
	#maxNumberOfPackets: number;
	#buffer: Packet[] = [];
	readonly #tickTimer: TickTimer;
	readonly #stats: PacketBufferStatistics;

	constructor(
		maxNumberOfPackets: number,
		tickTimer: TickTimer,
		stats: PacketBufferStatistics,
		smartFlushing?: Partial<SmartFlushingConfig>,
	) {
		this.#smartFlushingConfig = smartFlushing && { ...SMART_FLUSHING_DEFAULTS, ...smartFlushing };
		this.#maxNumberOfPackets = maxNumberOfPackets;
		this.#tickTimer = tickTimer;
		this.#stats = stats;
	}

	flush() {
		for (const packet of this.#buffer) {
			this.#logPacketDiscarded(packet.priority.codecLevel);
		}
		this.#buffer = [];
		this.#stats.flushedPacketBuffer();
	}

	partialFlush(targetLevelMs: number, sampleRate: number, lastDecodedLength: number) {
		const samplesPerMs = sampleRate / 1000;
		const targetSamples = Math.min(
			Math.trunc(targetLevelMs) * samplesPerMs,
			Math.floor((this.#maxNumberOfPackets * lastDecodedLength) / 2),
		);
		const thresholdSamples = Math.trunc(this.#smartFlushingConfig?.targetLevelThresholdMs ?? 0) * samplesPerMs;
		const limit = Math.max(targetSamples, thresholdSamples);
		while (
			this.#buffer.length > 0 &&
			(this.getSpanSamples(lastDecodedLength, sampleRate, false) > limit ||
				this.#buffer.length > Math.floor(this.#maxNumberOfPackets / 2))
		) {
			this.discardNextPacket();
		}
	}

	setMaxNumberOfPackets(maxNumberOfPackets: number) {
		this.#maxNumberOfPackets = maxNumberOfPackets;
		while (!this.empty && this.#buffer.length > maxNumberOfPackets) {
			this.discardNextPacket();
		}
	}

	get empty() {
		return this.#buffer.length === 0;
	}

	insertPacket(packet: Packet, lastDecodedLength: number, sampleRate: number, targetLevelMs: number) {
		if (packet.empty) {
			return PacketBuffer.INVALID_PACKET;
		}
		let returnValue = PacketBuffer.OK;
		packet.waitingTime = this.#tickTimer.getNewStopwatch();

		const config = this.#smartFlushingConfig;
		const full = this.#buffer.length >= this.#maxNumberOfPackets;
		if (config) {
			const targetMs = Math.max(config.targetLevelThresholdMs, targetLevelMs);
			const threshold = Math.trunc((config.targetLevelMultiplier * targetMs * sampleRate) / 1000);
			if (full || (threshold >= 0 && this.getSpanSamples(lastDecodedLength, sampleRate, false) >= threshold)) {
				this.partialFlush(targetLevelMs, sampleRate, lastDecodedLength);
				returnValue = PacketBuffer.PARTIAL_FLUSH;
			}
		} else if (full) {
			this.flush();
			returnValue = PacketBuffer.FLUSHED;
		}

		// Most packets arrive in order, so search from the newest end.
		let at = this.#buffer.length;
		let previous = this.#buffer[at - 1];
		while (previous && packet.lessThan(previous)) {
			at--;
			previous = this.#buffer[at - 1];
		}
		if (previous && packet.timestamp === previous.timestamp) {
			this.#logPacketDiscarded(packet.priority.codecLevel);
			return returnValue;
		}
		const next = this.#buffer[at];
		if (next && packet.timestamp === next.timestamp) {
			this.#logPacketDiscarded(next.priority.codecLevel);
			this.#buffer[at] = packet;
		} else {
			this.#buffer.splice(at, 0, packet);
		}
		return returnValue;
	}

	nextTimestamp(): TimestampResult {
		const first = this.#buffer[0];
		if (!first) {
			return { returnCode: PacketBuffer.BUFFER_EMPTY };
		}
		return { returnCode: PacketBuffer.OK, nextTimestamp: first.timestamp };
	}

	// This lookup uses unsigned timestamp values directly, including across wraparound.
	nextHigherTimestamp(timestamp: number): TimestampResult {
		if (this.#buffer.length === 0) {
			return { returnCode: PacketBuffer.BUFFER_EMPTY };
		}
		const next = this.#buffer.find((packet) => packet.timestamp >= timestamp);
		return next
			? { returnCode: PacketBuffer.OK, nextTimestamp: next.timestamp }
			: { returnCode: PacketBuffer.NOT_FOUND };
	}

	peekNextPacket(): Packet | undefined {
		return this.#buffer[0];
	}

	getNextPacket(): Packet | undefined {
		return this.#buffer.shift();
	}

	discardNextPacket() {
		const first = this.#buffer[0];
		if (!first) {
			return PacketBuffer.BUFFER_EMPTY;
		}
		this.#logPacketDiscarded(first.priority.codecLevel);
		this.#buffer.shift();
		return PacketBuffer.OK;
	}

	discardOldPackets(timestampLimit: number, horizonSamples: number) {
		this.#discardMatching((packet) =>
			PacketBuffer.isObsoleteTimestamp(packet.timestamp, timestampLimit, horizonSamples),
		);
	}

	discardAllOldPackets(timestampLimit: number) {
		this.discardOldPackets(timestampLimit, 0);
	}

	discardPacketsWithPayloadType(payloadType: number) {
		this.#discardMatching((packet) => packet.payloadType === payloadType);
	}

	#discardMatching(matches: (packet: Packet) => boolean) {
		this.#buffer = this.#buffer.filter((packet) => {
			if (!matches(packet)) {
				return true;
			}
			this.#logPacketDiscarded(packet.priority.codecLevel);
			return false;
		});
	}

	get numPacketsInBuffer() {
		return this.#buffer.length;
	}

	missingFrameOffsets(
		timestamp: number,
		frameSamples: number,
		lookback: number,
		age = (back: number) => back * frameSamples,
	) {
		const missing = new Set<number>();
		// Leave one slot for the primary frame and queue recoveries in decode order.
		const oldest = Math.min(lookback, Math.ceil(this.#maxNumberOfPackets) - 1);
		if (oldest <= 0) {
			return missing;
		}
		const queued = new Set<number>();
		for (const packet of this.#buffer) {
			queued.add(packet.timestamp);
		}
		for (let back = oldest; back > 0; back--) {
			if (!queued.has((timestamp - age(back)) >>> 0)) {
				missing.add(back);
			}
		}
		return missing;
	}

	// Count primary audio only. Unknown durations inherit the last known frame length.
	numSamplesInBuffer(lastDecodedLength: number) {
		let numSamples = 0;
		let lastDuration = lastDecodedLength;
		for (const packet of this.#buffer) {
			if (packet.frame) {
				if (packet.priority.codecLevel !== 0 || packet.priority.redLevel !== 0) {
					continue;
				}
				const duration = packet.frame.duration;
				if (duration > 0) {
					lastDuration = duration;
				}
			}
			numSamples += lastDuration;
		}
		return numSamples;
	}

	// Include the final packet's duration. During DTX its waiting time can extend that duration.
	getSpanSamples(lastDecodedLength: number, sampleRate: number, countWaitingTime: boolean) {
		const first = this.#buffer[0];
		const last = this.#buffer.at(-1);
		if (!first || !last) {
			return 0;
		}
		let span = (last.timestamp - first.timestamp) >>> 0;
		const waitingTimeSamples = (last.waitingTime?.elapsedMs ?? 0) * (sampleRate / 1000);
		if (countWaitingTime) {
			span += waitingTimeSamples;
		} else if (last.frame && last.frame.duration > 0) {
			let duration = last.frame.duration;
			if (last.frame.isDtxPacket) {
				duration = Math.max(duration, waitingTimeSamples);
			}
			span += duration;
		} else {
			span += lastDecodedLength;
		}
		return span;
	}

	containsDtxOrCngPacket(decoderDatabase: ComfortNoiseLookup) {
		return this.#buffer.some(
			(packet) => packet.frame?.isDtxPacket || decoderDatabase.isComfortNoise(packet.payloadType),
		);
	}

	// The horizon is exclusive. Zero covers the preceding half of the RTP timestamp range.
	static isObsoleteTimestamp(timestamp: number, timestampLimit: number, horizonSamples: number) {
		return (
			isNewerTimestamp(timestampLimit, timestamp) &&
			(horizonSamples === 0 || isNewerTimestamp(timestamp, (timestampLimit - horizonSamples) >>> 0))
		);
	}

	#logPacketDiscarded(codecLevel: number) {
		if (codecLevel > 0) {
			this.#stats.secondaryPacketsDiscarded(1);
		} else {
			this.#stats.packetsDiscarded(1);
		}
	}
}
