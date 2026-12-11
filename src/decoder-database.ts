// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/decoder_database.cc.

import type { AudioDecoder } from "./audio-decoder.ts";

export interface DecoderSpec<P> {
	// NetEq uses the sample rate as the RTP clock rate.
	sampleRateHz: number;
	// Created on first use and recreated after switching away from this payload type.
	create(): AudioDecoder<P>;
}

export class DecoderInfo<P> {
	readonly spec: DecoderSpec<P>;
	#decoder: AudioDecoder<P> | undefined;

	constructor(spec: DecoderSpec<P>) {
		this.spec = spec;
	}

	get sampleRateHz() {
		return this.spec.sampleRateHz;
	}

	get decoder() {
		this.#decoder ??= this.spec.create();
		return this.#decoder;
	}

	dropDecoder() {
		this.#decoder = undefined;
	}

	get isComfortNoise() {
		return false;
	}

	get isDtmf() {
		return false;
	}

	get isRed() {
		return false;
	}
}

export class DecoderDatabase<P> {
	readonly #decoders = new Map<number, DecoderInfo<P>>();
	#active: DecoderInfo<P> | undefined;

	registerPayload(payloadType: number, spec: DecoderSpec<P>) {
		if (!Number.isInteger(payloadType) || payloadType < 0 || payloadType > 0x7f) {
			return false;
		}
		if (this.#decoders.has(payloadType)) {
			return false;
		}
		this.#decoders.set(payloadType, new DecoderInfo(spec));
		return true;
	}

	remove(payloadType: number) {
		if (this.#active === this.#decoders.get(payloadType)) {
			this.#active = undefined;
		}
		return this.#decoders.delete(payloadType);
	}

	removeAll() {
		this.#decoders.clear();
		this.#active = undefined;
	}

	getDecoderInfo(payloadType: number) {
		return this.#decoders.get(payloadType);
	}

	getDecoder(payloadType: number) {
		return this.#decoders.get(payloadType)?.decoder;
	}

	isComfortNoise(payloadType: number) {
		return this.#decoders.get(payloadType)?.isComfortNoise ?? false;
	}

	isDtmf(payloadType: number) {
		return this.#decoders.get(payloadType)?.isDtmf ?? false;
	}

	isRed(payloadType: number) {
		return this.#decoders.get(payloadType)?.isRed ?? false;
	}

	// Returns whether the active decoder changed, or undefined for an unregistered payload type.
	setActiveDecoder(payloadType: number): boolean | undefined {
		const next = this.#decoders.get(payloadType);
		if (!next) {
			return undefined;
		}
		if (this.#active === next) {
			return false;
		}
		this.#active?.dropDecoder();
		this.#active = next;
		return true;
	}

	get activeDecoder() {
		return this.#active?.decoder;
	}
}
