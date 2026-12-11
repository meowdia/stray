// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import { MAX_NUMBER_OF_AUDIO_CHANNELS } from "./audio-multi-vector.ts";
import { createDecoderAdapter, type DecoderPacket, MAX_FRAME_MS } from "./decoder-adapter.ts";
import type { DelayManagerConfig } from "./delay-manager.ts";
import {
	type AccelerateFactory,
	createAudioFrame,
	type ExpandFactory,
	NetEq,
	type NetEqOptions,
	type PreemptiveExpandFactory,
} from "./neteq.ts";
import type { NetEqControllerFactory, NetEqOperation } from "./neteq-controller.ts";
import type { SmartFlushingConfig } from "./packet-buffer.ts";
import { SAMPLE_RATES } from "./sample-rate.ts";
import type { NetEqLifetimeStatistics } from "./statistics-calculator.ts";

const BLOCK_MS = 10;
const DEFAULT_DURATION_US = 20_000;
const PAYLOAD_TYPE = 0;

export interface Decoder<P = Uint8Array> {
	/** Return one equal-length PCM array per channel, with samples in [−1, 1]. Return `undefined` to conceal a loss. */
	decode(payload: P): readonly Float32Array[] | undefined;
	/** Decode a missing frame from redundancy in this payload. A `back` of 1 selects the preceding frame. */
	recover?(payload: P, back: number): readonly Float32Array[] | undefined;
	/** Supply at least `samples` per channel, or return `undefined` to use built-in concealment. */
	conceal?(samples: number): readonly Float32Array[] | undefined;
	/** Supply comfort noise between DTX packets. Short blocks are requested again. The fallback is silence. */
	comfortNoise?(samples: number): readonly Float32Array[] | undefined;
	reset?(): void;
}

export interface StrayOptions<P = Uint8Array> {
	decoder: Decoder<P>;
	/** Decoder and output sample rate in Hz. Supported rates are 8000, 16000, 32000, 44100 and 48000. */
	sampleRate: number;
	/** Channel count, from 1 (default) to 16. */
	channels?: number;
	/** Minimum target delay in milliseconds. */
	minimumDelay?: number;
	/** Maximum target delay in milliseconds. Zero disables the cap. */
	maximumDelay?: number;
	/** Packet arrival clock in milliseconds. The default clock advances 10 ms per playout block. */
	clock?: () => number;
	/** Adjust playback speed to reach the target delay. Defaults to true. */
	timeStretching?: boolean;
	/** Allow several pitch periods to be removed at once when the buffer is far above target. */
	fastAccelerate?: boolean;
	/** Packet buffer capacity. Defaults to 200 packets. */
	maxPackets?: number;
	controller?: NetEqControllerFactory;
	delayManager?: Partial<DelayManagerConfig>;
	smartFlushing?: SmartFlushingConfig;
	expand?: ExpandFactory;
	accelerate?: AccelerateFactory;
	preemptiveExpand?: PreemptiveExpandFactory;
}

export interface PushOptions {
	/** Packet duration in microseconds. Defaults to the previous packet's duration, initially 20 ms. */
	duration?: number;
	/** Number of preceding frames recoverable from this payload. Each has the current frame's duration. */
	redundancy?: number;
	/** Treat this packet's decoded audio as comfort noise during discontinuous transmission. */
	dtx?: boolean;
}

export type Operation =
	| "normal"
	| "merge"
	| "expand"
	| "accelerate"
	| "fastAccelerate"
	| "preemptiveExpand"
	| "comfortNoise";

export type Statistics = NetEqLifetimeStatistics;

export class Stray<P = Uint8Array> {
	readonly #decoder: Decoder<P>;
	readonly #sampleRate: number;
	readonly #blockSamples: number;
	readonly #engine: NetEq<DecoderPacket<P>>;
	readonly #frame = createAudioFrame();
	#maximumDelay = 0;
	#started = false;
	#operation: Operation | undefined;

	#senderOriginUs: number | undefined;
	#gridOffsetSamples = 0;
	#gridStartSamples = 0;
	#gridPeriod = 0;
	#latestEndSamples = 0;
	#durationUs = DEFAULT_DURATION_US;

	readonly #outputBlock: Float32Array[];
	#readOffset = 0;
	#remainingSamples = 0;
	#blockSenderStart: number | undefined;

	constructor(options: StrayOptions<P>) {
		const {
			decoder,
			sampleRate,
			channels = 1,
			minimumDelay = 0,
			maximumDelay = 0,
			timeStretching = true,
			fastAccelerate = false,
			maxPackets,
			clock,
			...parts
		} = options;
		if (!SAMPLE_RATES.includes(sampleRate)) {
			throw new RangeError(`The sample rate must be one of ${SAMPLE_RATES.join(", ")} Hz`);
		}
		if (!Number.isInteger(channels) || channels < 1 || channels > MAX_NUMBER_OF_AUDIO_CHANNELS) {
			throw new RangeError(`There must be from 1 to ${MAX_NUMBER_OF_AUDIO_CHANNELS} channels`);
		}
		this.#decoder = decoder;
		this.#sampleRate = sampleRate;
		this.#blockSamples = (sampleRate * BLOCK_MS) / 1000;
		this.#outputBlock = Array.from({ length: channels }, () => new Float32Array(this.#blockSamples));

		const engineOptions: NetEqOptions = {
			...parts,
			sampleRateHz: sampleRate,
			noTimeStretching: !timeStretching,
			enableFastAccelerate: fastAccelerate,
		};
		if (clock) {
			engineOptions.clock = { now: clock };
		}
		if (maxPackets !== undefined) {
			engineOptions.maxPacketsInBuffer = maxPackets;
		}
		this.#engine = new NetEq(engineOptions);
		const adapter = createDecoderAdapter(decoder, sampleRate, channels, this.#blockSamples, this.#engine);
		this.#engine.registerPayloadType(PAYLOAD_TYPE, { sampleRateHz: sampleRate, create: () => adapter });

		this.minimumDelay = minimumDelay;
		this.maximumDelay = maximumDelay;
	}

	/** Target playout delay in milliseconds. */
	get targetDelay() {
		return this.#engine.targetDelayMs;
	}

	/** Smoothed buffer level in milliseconds, including decoded audio waiting for the next pull. */
	get delay() {
		if (!this.#started) {
			return 0;
		}
		return this.#engine.filteredCurrentDelayMs + (this.#remainingSamples * 1000) / this.#sampleRate;
	}

	get minimumDelay() {
		return this.#engine.baseMinimumDelayMs;
	}

	set minimumDelay(ms: number) {
		if (!this.#engine.setBaseMinimumDelayMs(ms)) {
			throw new RangeError("The minimum delay must be from 0 to 10000 ms");
		}
	}

	/** Zero disables the cap. A positive cap takes precedence over the minimum delay. */
	get maximumDelay() {
		return this.#maximumDelay;
	}

	set maximumDelay(ms: number) {
		if (!this.#engine.setMaximumDelay(ms)) {
			throw new RangeError("The maximum delay must be from 0 to 10000 ms");
		}
		this.#maximumDelay = ms;
	}

	/**
	 * Sender timestamp of the next output sample, in microseconds.
	 * Undefined before decoding and during comfort noise.
	 */
	get playoutTimestamp(): number | undefined {
		if (this.#senderOriginUs === undefined || this.#blockSenderStart === undefined) {
			return undefined;
		}
		return this.#senderOriginUs + ((this.#blockSenderStart + this.#readOffset) * 1_000_000) / this.#sampleRate;
	}

	/** Operation used for the most recent 10 ms playout block. */
	get operation() {
		return this.#operation;
	}

	get stats(): Statistics {
		return this.#engine.lifetimeStatistics;
	}

	/** Queue a packet with the sender timestamp of its first sample, in microseconds. */
	push(payload: P, timestamp: number, options: PushOptions = {}) {
		if (!Number.isFinite(timestamp)) {
			throw new RangeError("The timestamp must be a finite number of µs");
		}
		const durationUs = options.duration ?? this.#durationUs;
		const period = (durationUs * this.#sampleRate) / 1_000_000;
		const nearest = Math.round(period);
		if (!(nearest >= 1 && durationUs <= MAX_FRAME_MS * 1000)) {
			throw new RangeError(`A packet must hold from one sample to ${MAX_FRAME_MS} ms of audio`);
		}
		const redundancy = options.redundancy ?? 0;
		if (!Number.isInteger(redundancy) || redundancy < 0) {
			throw new RangeError("The redundancy must be a whole number of frames");
		}
		this.#durationUs = durationUs;

		// A whole-sample codec frame may advertise a duration rounded to microseconds
		// (e.g. 1024 samples at 44.1 kHz). Keep that period exactly integral.
		const framePeriod =
			this.#sampleRate !== 44100 || period < 1 || Math.abs(period - nearest) <= this.#sampleRate / 1_000_000
				? nearest
				: period;
		const { origin, index } = this.#packetPosition(timestamp, framePeriod);
		const start = Math.round(origin + index * framePeriod);
		const end = origin + (index + 1) * framePeriod;
		if (end > this.#latestEndSamples) {
			// Keep decimal sample periods from accumulating floating-point error
			// when this boundary becomes the origin of a different cadence.
			this.#latestEndSamples = Math.floor(end) + Math.round((end - Math.floor(end)) * 1e9) / 1e9;
			this.#gridStartSamples = origin;
			this.#gridPeriod = framePeriod;
		}
		this.#engine.insertPacket(
			{ payloadType: PAYLOAD_TYPE, sequenceNumber: 0, timestamp: start >>> 0 },
			{ payload, period: framePeriod, origin, index, dtx: options.dtx === true, redundancy },
		);
		this.#started = true;
	}

	/**
	 * Fill equal-length output channels, duplicating mono across channels.
	 * Before the first packet, write silence and return false.
	 */
	pull(output: readonly Float32Array[]): boolean {
		const length = output[0]?.length ?? 0;
		if (output.some((channel) => channel.length !== length)) {
			throw new RangeError("Every output array must be the same length");
		}
		if (!this.#started) {
			for (const channel of output) {
				channel.fill(0);
			}
			return false;
		}
		let written = 0;
		while (written < length) {
			if (this.#remainingSamples === 0) {
				this.#decodeBlock();
			}
			const count = Math.min(length - written, this.#remainingSamples);
			output.forEach((channel, index) => {
				const held = this.#outputBlock[this.#outputBlock.length === 1 ? 0 : index];
				if (held) {
					channel.set(held.subarray(this.#readOffset, this.#readOffset + count), written);
				} else {
					channel.fill(0, written, written + count);
				}
			});
			this.#readOffset += count;
			this.#remainingSamples -= count;
			written += count;
		}
		return true;
	}

	/** Clear queued audio and reset the decoder. The next packet starts a new timeline. */
	reset() {
		this.#engine.flushBuffers();
		this.#decoder.reset?.();
		this.#started = false;
		this.#operation = undefined;
		this.#senderOriginUs = undefined;
		this.#gridOffsetSamples = 0;
		this.#gridStartSamples = 0;
		this.#gridPeriod = 0;
		this.#latestEndSamples = 0;
		this.#durationUs = DEFAULT_DURATION_US;
		this.#readOffset = 0;
		this.#remainingSamples = 0;
		this.#blockSenderStart = undefined;
	}

	#packetPosition(timestamp: number, period: number) {
		this.#senderOriginUs ??= timestamp;
		const senderSamples = ((timestamp - this.#senderOriginUs) * this.#sampleRate) / 1_000_000;
		const estimate = senderSamples + this.#gridOffsetSamples;
		// Anchor the grid once so a fractional period retains its phase across
		// losses, reordering and long runs. Only packet boundaries are rounded.
		const fractionalClock = this.#sampleRate === 44100;
		const samePeriod = this.#gridPeriod === period;
		let origin = fractionalClock && samePeriod ? this.#gridStartSamples : this.#latestEndSamples;
		let index = Math.round((estimate - origin) / period);
		let position = origin + index * period;
		const error = (boundary: number) =>
			Math.min(Math.abs(estimate - boundary), Math.abs(estimate - Math.round(boundary)));
		let tolerance = period / 4;
		if (fractionalClock && !samePeriod && this.#gridPeriod > 0) {
			// A packet arriving across a cadence change can still begin on the
			// preceding grid, e.g. the final packet of that cadence arrived late.
			tolerance = 1;
			const previousIndex = Math.round((estimate - this.#gridStartSamples) / this.#gridPeriod);
			const previousBoundary = this.#gridStartSamples + previousIndex * this.#gridPeriod;
			const incomingIndex = Math.round((estimate - this.#gridStartSamples) / period);
			const incomingBoundary = this.#gridStartSamples + incomingIndex * period;
			if (error(previousBoundary) <= error(position)) {
				origin = previousBoundary;
				index = 0;
				position = origin;
			}
			if (error(incomingBoundary) < error(position)) {
				origin = this.#gridStartSamples;
				index = incomingIndex;
				position = incomingBoundary;
			}
		}
		const nativeSample = Math.round(senderSamples);
		const timestampResolution = this.#sampleRate / 1_000_000;
		const exactNativeStart =
			fractionalClock &&
			Math.abs(this.#gridOffsetSamples) <= timestampResolution &&
			Math.abs(senderSamples - nativeSample) <= timestampResolution;
		if ((exactNativeStart && nativeSample !== Math.round(position)) || error(position) > tolerance) {
			origin = exactNativeStart ? nativeSample : Math.round(estimate);
			index = 0;
			position = origin;
		}
		// A sender may timestamp either its nominal boundary or the corresponding
		// native PCM sample. Keep their sub-sample difference out of clock drift.
		const rounded = Math.round(position);
		if (!fractionalClock || position >= this.#latestEndSamples - tolerance) {
			this.#gridOffsetSamples =
				Math.abs(estimate - rounded) < Math.abs(estimate - position)
					? rounded - senderSamples
					: position - senderSamples;
		}
		return { origin, index };
	}

	// Map a wrapping 32-bit engine timestamp to the nearest sample position relative to the newest packet.
	#unwrapTimestamp(timestamp: number) {
		const end = Math.round(this.#latestEndSamples);
		return end + (((timestamp >>> 0) - (end >>> 0)) | 0);
	}

	#decodeBlock() {
		const frame = this.#frame;
		frame.samplesPerChannel = 0;
		this.#engine.getAudio(frame);
		// getAudio can return a playable frame even when it reports a decode error.
		const samples = frame.samplesPerChannel;
		const channels = frame.numChannels;
		this.#outputBlock.forEach((held, channel) => {
			if (samples === 0 || frame.muted || channel >= channels) {
				held.fill(0);
				return;
			}
			for (let i = 0; i < samples; i++) {
				held[i] = (frame.data[i * channels + channel] as number) / 32768;
			}
		});
		this.#readOffset = 0;
		this.#remainingSamples = samples || this.#blockSamples;
		this.#blockSenderStart =
			samples === 0 || this.#engine.playoutTimestamp === undefined
				? undefined
				: this.#unwrapTimestamp(frame.timestamp) - this.#gridOffsetSamples;
		this.#operation = toOperation(this.#engine.lastOperation);
	}
}

function toOperation(operation: NetEqOperation): Operation | undefined {
	switch (operation) {
		case "codecInternalCng":
		case "rfc3389Cng":
		case "rfc3389CngNoPacket":
			return "comfortNoise";
		case "dtmf":
		case "undefined":
			return undefined;
		default:
			return operation;
	}
}
