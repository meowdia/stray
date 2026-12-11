// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/sync_buffer.cc.

import { AudioMultiVector } from "./audio-multi-vector.ts";

// Fixed-length buffer. Samples before nextIndex are playout history. The rest are pending.
export class SyncBuffer extends AudioMultiVector {
	#nextIndex: number;
	#endTimestamp = 0;
	// First sample after the DTMF tone.
	#dtmfIndex = 0;

	// The initial silence counts as played history.
	constructor(channels: number, length: number) {
		super(channels, length);
		this.#nextIndex = length;
	}

	get futureLength() {
		return this.size - this.#nextIndex;
	}

	override pushBack(appendThis: AudioMultiVector) {
		const samplesAdded = appendThis.size;
		super.pushBack(appendThis);
		this.#discardFront(samplesAdded);
	}

	override pushBackInterleaved(appendThis: Int16Array) {
		const sizeBeforeAdding = this.size;
		super.pushBackInterleaved(appendThis);
		this.#discardFront(this.size - sizeBeforeAdding);
	}

	#discardFront(length: number) {
		super.popFront(length);
		this.#nextIndex = Math.max(0, this.#nextIndex - length);
		this.#dtmfIndex = Math.max(0, this.#dtmfIndex - length);
	}

	pushFrontZeros(length: number) {
		this.insertZerosAtIndex(length, 0);
	}

	insertZerosAtIndex(length: number, position: number) {
		position = Math.min(position, this.size);
		length = Math.min(length, this.size - position);
		super.popBack(length);
		for (const channel of this.channelVectors) {
			channel.insertZerosAt(length, position);
		}
		if (this.#nextIndex >= position) {
			this.nextIndex = this.#nextIndex + length;
		}
		if (this.#dtmfIndex > 0 && this.#dtmfIndex >= position) {
			this.dtmfIndex = this.#dtmfIndex + length;
		}
	}

	replaceAtIndex(insertThis: AudioMultiVector, length: number, position: number): void;
	replaceAtIndex(insertThis: AudioMultiVector, position: number): void;
	replaceAtIndex(insertThis: AudioMultiVector, lengthOrPosition: number, start?: number) {
		let length = start === undefined ? insertThis.size : lengthOrPosition;
		const position = Math.min(start ?? lengthOrPosition, this.size);
		length = Math.min(length, this.size - position);
		this.overwriteAt(insertThis, length, position);
	}

	// Reads whole interleaved frames. An unsuccessful read preserves the playout position and destination.
	getNextAudioInterleaved(samplesPerChannel: number, audio: Int16Array) {
		const read = this.readInterleavedFromIndex(this.#nextIndex, audio.subarray(0, samplesPerChannel * this.channels));
		if (read) {
			this.#nextIndex += samplesPerChannel;
		}
		return read;
	}

	increaseEndTimestamp(increment: number) {
		this.#endTimestamp = (this.#endTimestamp + increment) >>> 0;
	}

	flush() {
		this.zeros(this.size);
		this.#nextIndex = this.size;
		this.#endTimestamp = 0;
		this.#dtmfIndex = 0;
	}

	get nextIndex() {
		return this.#nextIndex;
	}

	set nextIndex(value: number) {
		this.#nextIndex = Math.min(value, this.size);
	}

	get endTimestamp() {
		return this.#endTimestamp;
	}

	set endTimestamp(value: number) {
		this.#endTimestamp = value >>> 0;
	}

	get dtmfIndex() {
		return this.#dtmfIndex;
	}

	set dtmfIndex(value: number) {
		this.#dtmfIndex = Math.min(value, this.size);
	}
}
