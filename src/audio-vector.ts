// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/audio_vector.cc.

const DEFAULT_INITIAL_SIZE = 10;

export class AudioVector {
	#array: Int16Array;
	#beginIndex = 0;
	#endIndex: number;

	constructor(initialSize?: number) {
		const size = initialSize ?? DEFAULT_INITIAL_SIZE;
		this.#array = new Int16Array(size + 1);
		this.#endIndex = size;
		if (initialSize === undefined) {
			this.clear();
		}
	}

	clear() {
		this.#beginIndex = 0;
		this.#endIndex = 0;
	}

	copyTo(copyTo: AudioVector): void;
	copyTo(length: number, position: number, copyTo: Int16Array): void;
	// Returns false and leaves the destination untouched if the full range is unavailable.
	copyTo(position: number, dst: Int16Array): boolean;
	copyTo(
		target: AudioVector | number,
		positionOrView?: number | Int16Array,
		destination?: Int16Array,
	): boolean | undefined {
		if (target instanceof AudioVector) {
			const size = this.size;
			target.#reserve(size);
			this.#copyToArray(size, 0, target.#array);
			target.#beginIndex = 0;
			target.#endIndex = size;
			return undefined;
		}
		if (typeof positionOrView === "number" && destination) {
			this.#copyToArray(target, positionOrView, destination);
			return undefined;
		}
		if (typeof positionOrView !== "object") {
			throw new TypeError("Copying samples requires a destination buffer");
		}
		if (this.size - target < positionOrView.length) {
			return false;
		}
		this.#copyToArray(positionOrView.length, target, positionOrView);
		return true;
	}

	#copyToArray(length: number, position: number, copyTo: Int16Array) {
		if (length === 0) {
			return;
		}
		length = Math.min(length, this.size - position);
		const copyIndex = (this.#beginIndex + position) % this.#array.length;
		const firstChunkLength = Math.min(length, this.#array.length - copyIndex);
		copyTo.set(this.#array.subarray(copyIndex, copyIndex + firstChunkLength));
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			copyTo.set(this.#array.subarray(0, remainingLength), firstChunkLength);
		}
	}

	pushFront(prependThis: AudioVector): void;
	pushFront(prependThis: Int16Array, length: number): void;
	pushFront(prependThis: AudioVector | Int16Array, length?: number) {
		if (!(prependThis instanceof AudioVector)) {
			this.#pushFrontArray(prependThis, length ?? 0);
			return;
		}
		const prependLength = prependThis.size;
		if (prependLength === 0) {
			return;
		}
		this.#reserve(this.size + prependLength);
		const firstChunkLength = Math.min(prependLength, prependThis.#array.length - prependThis.#beginIndex);
		const remainingLength = prependLength - firstChunkLength;
		if (remainingLength > 0) {
			this.#pushFrontArray(prependThis.#array, remainingLength);
		}
		this.#pushFrontArray(prependThis.#array.subarray(prependThis.#beginIndex), firstChunkLength);
	}

	#pushFrontArray(prependThis: Int16Array | undefined, length: number) {
		if (length === 0) {
			return;
		}
		this.#reserve(this.size + length);
		const firstChunkLength = Math.min(length, this.#beginIndex);
		this.#writeChunk(prependThis, length - firstChunkLength, firstChunkLength, this.#beginIndex - firstChunkLength);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.#writeChunk(prependThis, 0, remainingLength, this.#array.length - remainingLength);
		}
		this.#beginIndex = (this.#beginIndex + this.#array.length - length) % this.#array.length;
	}

	pushBack(appendThis: AudioVector): void;
	pushBack(appendThis: AudioVector, length: number, position: number): void;
	pushBack(appendThis: Int16Array, length: number): void;
	pushBack(appendThis: AudioVector | Int16Array, length?: number, position?: number) {
		if (!(appendThis instanceof AudioVector)) {
			this.#pushBackArray(appendThis, length ?? 0);
			return;
		}
		if (length === undefined) {
			length = appendThis.size;
			position = 0;
		}
		if (length === 0) {
			return;
		}
		this.#reserve(this.size + length);
		const startIndex = (appendThis.#beginIndex + (position ?? 0)) % appendThis.#array.length;
		const firstChunkLength = Math.min(length, appendThis.#array.length - startIndex);
		this.#pushBackArray(appendThis.#array.subarray(startIndex), firstChunkLength);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.#pushBackArray(appendThis.#array, remainingLength);
		}
	}

	#pushBackArray(appendThis: Int16Array | undefined, length: number) {
		if (length === 0) {
			return;
		}
		this.#reserve(this.size + length);
		const firstChunkLength = Math.min(length, this.#array.length - this.#endIndex);
		this.#writeChunk(appendThis, 0, firstChunkLength, this.#endIndex);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.#writeChunk(appendThis, firstChunkLength, remainingLength, 0);
		}
		this.#endIndex = (this.#endIndex + length) % this.#array.length;
	}

	popFront(length: number) {
		if (length === 0) {
			return;
		}
		length = Math.min(length, this.size);
		this.#beginIndex = (this.#beginIndex + length) % this.#array.length;
	}

	popBack(length: number) {
		if (length === 0) {
			return;
		}
		length = Math.min(length, this.size);
		this.#endIndex = (this.#endIndex + this.#array.length - length) % this.#array.length;
	}

	extend(extraLength: number) {
		this.#pushBackArray(undefined, extraLength);
	}

	insertAt(samples: Int16Array, length: number, position: number) {
		this.#insertAt(samples, length, position);
	}

	insertZerosAt(length: number, position: number) {
		this.#insertAt(undefined, length, position);
	}

	#insertAt(insertThis: Int16Array | undefined, length: number, position: number) {
		if (length === 0) {
			return;
		}
		position = Math.min(this.size, position);
		// Move the shorter side to make room.
		if (position <= this.size - position) {
			this.#insertByPushFront(insertThis, length, position);
		} else {
			this.#insertByPushBack(insertThis, length, position);
		}
	}

	overwriteAt(insertThis: AudioVector | Int16Array, length: number, position: number) {
		if (!(insertThis instanceof AudioVector)) {
			this.#overwriteAtArray(insertThis, length, position);
			return;
		}
		if (length === 0) {
			return;
		}
		position = Math.min(this.size, position);
		const newSize = Math.max(this.size, position + length);
		this.#reserve(newSize);
		const firstChunkLength = Math.min(length, insertThis.#array.length - insertThis.#beginIndex);
		this.#overwriteAtArray(insertThis.#array.subarray(insertThis.#beginIndex), firstChunkLength, position);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.#overwriteAtArray(insertThis.#array, remainingLength, position + firstChunkLength);
		}
	}

	#overwriteAtArray(insertThis: Int16Array, length: number, position: number) {
		if (length === 0) {
			return;
		}
		position = Math.min(this.size, position);
		const newSize = Math.max(this.size, position + length);
		this.#reserve(newSize);
		const overwriteIndex = (this.#beginIndex + position) % this.#array.length;
		const firstChunkLength = Math.min(length, this.#array.length - overwriteIndex);
		this.#array.set(insertThis.subarray(0, firstChunkLength), overwriteIndex);
		const remainingLength = length - firstChunkLength;
		if (remainingLength > 0) {
			this.#array.set(insertThis.subarray(firstChunkLength, length), 0);
		}
		this.#endIndex = (this.#beginIndex + newSize) % this.#array.length;
	}

	crossFade(appendThis: AudioVector, fadeLength: number) {
		fadeLength = Math.min(fadeLength, this.size, appendThis.size);
		const position = this.size - fadeLength + this.#beginIndex;
		const alphaStep = Math.trunc(16384 / (fadeLength + 1));
		let alpha = 16384;
		for (let i = 0; i < fadeLength; ++i) {
			alpha -= alphaStep;
			const index = (position + i) % this.#array.length;
			this.#array[index] =
				(Math.imul(alpha, this.#array[index] ?? 0) + Math.imul(16384 - alpha, appendThis.get(i)) + 8192) >> 14;
		}
		const samplesToPushBack = appendThis.size - fadeLength;
		if (samplesToPushBack > 0) {
			this.pushBack(appendThis, samplesToPushBack, fadeLength);
		}
	}

	get size() {
		return (this.#endIndex + this.#array.length - this.#beginIndex) % this.#array.length;
	}

	get empty() {
		return this.#beginIndex === this.#endIndex;
	}

	get(index: number) {
		let ix = this.#beginIndex + index;
		if (ix >= this.#array.length) {
			ix -= this.#array.length;
		}
		return this.#array[ix] ?? 0;
	}

	set(index: number, value: number) {
		let ix = this.#beginIndex + index;
		if (ix >= this.#array.length) {
			ix -= this.#array.length;
		}
		this.#array[ix] = value;
	}

	#reserve(requiredSize: number) {
		if (this.#array.length > requiredSize) {
			return;
		}
		const length = this.size;
		// Reserve one spare slot to distinguish a full ring from an empty one.
		const tempArray = new Int16Array(requiredSize + 1);
		this.#copyToArray(length, 0, tempArray);
		this.#array = tempArray;
		this.#beginIndex = 0;
		this.#endIndex = length;
	}

	#insertByPushBack(insertThis: Int16Array | undefined, length: number, position: number) {
		const moveChunkLength = this.size - position;
		let tempArray: Int16Array | undefined;
		if (moveChunkLength > 0) {
			tempArray = new Int16Array(moveChunkLength);
			this.#copyToArray(moveChunkLength, position, tempArray);
			this.popBack(moveChunkLength);
		}
		this.#reserve(this.size + length + moveChunkLength);
		this.#pushBackArray(insertThis, length);
		if (tempArray) {
			this.#pushBackArray(tempArray, moveChunkLength);
		}
	}

	#insertByPushFront(insertThis: Int16Array | undefined, length: number, position: number) {
		let tempArray: Int16Array | undefined;
		if (position > 0) {
			tempArray = new Int16Array(position);
			this.#copyToArray(position, 0, tempArray);
			this.popFront(position);
		}
		this.#reserve(this.size + length + position);
		this.#pushFrontArray(insertThis, length);
		if (tempArray) {
			this.#pushFrontArray(tempArray, position);
		}
	}

	#writeChunk(source: Int16Array | undefined, start: number, length: number, destination: number) {
		if (source === undefined) {
			this.#array.fill(0, destination, destination + length);
		} else {
			this.#array.set(source.subarray(start, start + length), destination);
		}
	}
}
