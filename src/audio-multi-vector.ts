// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/audio_multi_vector.cc.

import { AudioVector } from "./audio-vector.ts";

export const MAX_NUMBER_OF_AUDIO_CHANNELS = 16;

// The channel vectors have the same length. Positions and lengths are in samples per channel.
export class AudioMultiVector {
	protected readonly channelVectors: readonly AudioVector[];

	constructor(channels: number, initialSize = 0) {
		if (!(channels > 0 && channels <= MAX_NUMBER_OF_AUDIO_CHANNELS)) {
			throw new RangeError(
				`An AudioMultiVector has from 1 to ${MAX_NUMBER_OF_AUDIO_CHANNELS} channels, not ${channels}`,
			);
		}
		this.channelVectors = Array.from({ length: channels }, () =>
			initialSize ? new AudioVector(initialSize) : new AudioVector(),
		);
	}

	clear() {
		for (const channel of this.channelVectors) {
			channel.clear();
		}
	}

	zeros(length: number) {
		for (const channel of this.channelVectors) {
			channel.clear();
			channel.extend(length);
		}
	}

	copyTo(copyTo: AudioMultiVector | null | undefined) {
		if (copyTo) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).copyTo(copyTo.channel(i));
			}
		}
	}

	pushBackInterleaved(appendThis: Int16Array) {
		if (appendThis.length === 0) {
			return;
		}
		const channels = this.channels;
		if (channels === 1) {
			this.channel(0).pushBack(appendThis, appendThis.length);
			return;
		}
		const lengthPerChannel = Math.trunc(appendThis.length / channels);
		const tempArray = new Int16Array(lengthPerChannel);
		for (let channel = 0; channel < channels; ++channel) {
			for (let i = 0; i < lengthPerChannel; ++i) {
				tempArray[i] = appendThis[channel + i * channels] ?? 0;
			}
			this.channel(channel).pushBack(tempArray, lengthPerChannel);
		}
	}

	pushBack(appendThis: AudioMultiVector) {
		if (this.channels === appendThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).pushBack(appendThis.channel(i));
			}
		}
	}

	// Appends from the given index, inclusive. Indices past the end select the last sample.
	pushBackFromIndex(appendThis: AudioMultiVector, index: number) {
		index = Math.min(index, appendThis.size - 1);
		const length = appendThis.size - index;
		if (this.channels === appendThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).pushBack(appendThis.channel(i), length, index);
			}
		}
	}

	popFront(length: number) {
		for (const channel of this.channelVectors) {
			channel.popFront(length);
		}
	}

	popBack(length: number) {
		for (const channel of this.channelVectors) {
			channel.popBack(length);
		}
	}

	// The requested length is per channel. The return value counts all interleaved samples written.
	readInterleaved(length: number, destination: Int16Array) {
		return this.readInterleavedFromIndex(0, length, destination);
	}

	readInterleavedFromIndex(startIndex: number, length: number, destination: Int16Array): number;
	// Returns false before writing if the requested frames are unavailable.
	readInterleavedFromIndex(startIndex: number, dst: Int16Array): boolean;
	readInterleavedFromIndex(
		startIndex: number,
		lengthOrView: number | Int16Array,
		destination?: Int16Array,
	): number | boolean {
		if (typeof lengthOrView !== "number") {
			const length = Math.trunc(lengthOrView.length / this.channels);
			if (startIndex + length > this.size) {
				return false;
			}
			if (this.channels === 1) {
				return this.channel(0).copyTo(startIndex, lengthOrView);
			}
			this.#writeInterleaved(startIndex, length, lengthOrView);
			return true;
		}
		if (!destination) {
			throw new TypeError("Reading interleaved samples requires a destination buffer");
		}
		startIndex = Math.min(startIndex, this.size);
		const length = Math.min(lengthOrView, this.size - startIndex);
		if (this.channels === 1) {
			this.channel(0).copyTo(length, startIndex, destination);
			return length;
		}
		return this.#writeInterleaved(startIndex, length, destination);
	}

	#writeInterleaved(startIndex: number, length: number, destination: Int16Array) {
		let index = 0;
		for (let i = 0; i < length; ++i) {
			for (const channel of this.channelVectors) {
				destination[index++] = channel.get(startIndex + i);
			}
		}
		return index;
	}

	readInterleavedFromEnd(length: number, destination: Int16Array) {
		length = Math.min(length, this.size);
		return this.readInterleavedFromIndex(this.size - length, length, destination);
	}

	overwriteAt(insertThis: AudioMultiVector, length: number, position: number) {
		length = Math.min(length, insertThis.size);
		if (this.channels === insertThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).overwriteAt(insertThis.channel(i), length, position);
			}
		}
	}

	crossFade(appendThis: AudioMultiVector, fadeLength: number) {
		if (this.channels === appendThis.channels) {
			for (let i = 0; i < this.channels; ++i) {
				this.channel(i).crossFade(appendThis.channel(i), fadeLength);
			}
		}
	}

	get channels() {
		return this.channelVectors.length;
	}

	get size() {
		return this.channel(0).size;
	}

	// Zero-pads each channel to the requested minimum length.
	assertSize(requiredSize: number) {
		if (this.size < requiredSize) {
			const extendLength = requiredSize - this.size;
			for (const channel of this.channelVectors) {
				channel.extend(extendLength);
			}
		}
	}

	get empty() {
		return this.channel(0).empty;
	}

	copyChannel(fromChannel: number, toChannel: number) {
		this.channel(fromChannel).copyTo(this.channel(toChannel));
	}

	channel(index: number): AudioVector {
		const channel = this.channelVectors[index];
		if (!channel) {
			throw new RangeError(`There is no channel ${index}`);
		}
		return channel;
	}
}
