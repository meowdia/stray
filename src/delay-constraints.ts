// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2024 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/delay_constraints.cc.

const MAX_BASE_MINIMUM_DELAY_MS = 10000;

export class DelayConstraints {
	readonly #maxPacketsInBuffer: number;
	#baseMinimumDelayMs: number;
	#effectiveMinimumDelayMs: number;
	#minimumDelayMs = 0;
	#maximumDelayMs = 0;
	#packetLengthMs = 0;

	constructor(maxPacketsInBuffer: number, baseMinimumDelayMs: number) {
		this.#maxPacketsInBuffer = maxPacketsInBuffer;
		this.#baseMinimumDelayMs = baseMinimumDelayMs;
		this.#effectiveMinimumDelayMs = baseMinimumDelayMs;
	}

	get baseMinimumDelay() {
		return this.#baseMinimumDelayMs;
	}

	get effectiveMinimumDelay() {
		return this.#effectiveMinimumDelayMs;
	}

	clamp(delayMs: number) {
		let delay = Math.max(delayMs, this.#effectiveMinimumDelayMs);
		if (this.#maximumDelayMs > 0) {
			delay = Math.min(delay, this.#maximumDelayMs);
		}
		if (this.#packetLengthMs > 0) {
			delay = Math.min(delay, this.#bufferDelayLimitMs());
		}
		return delay;
	}

	setPacketAudioLength(lengthMs: number) {
		if (lengthMs <= 0) {
			return false;
		}
		this.#packetLengthMs = lengthMs;
		return true;
	}

	setMinimumDelay(delayMs: number) {
		if (delayMs < 0 || delayMs > this.#minimumDelayUpperBound()) {
			return false;
		}
		this.#minimumDelayMs = delayMs;
		this.#updateEffectiveMinimumDelay();
		return true;
	}

	// Zero disables the configured maximum delay.
	setMaximumDelay(delayMs: number) {
		if (delayMs !== 0 && delayMs < this.#minimumDelayMs) {
			return false;
		}
		this.#maximumDelayMs = delayMs;
		this.#updateEffectiveMinimumDelay();
		return true;
	}

	setBaseMinimumDelay(delayMs: number) {
		if (delayMs < 0 || delayMs > MAX_BASE_MINIMUM_DELAY_MS) {
			return false;
		}
		this.#baseMinimumDelayMs = delayMs;
		this.#updateEffectiveMinimumDelay();
		return true;
	}

	#updateEffectiveMinimumDelay() {
		const base = Math.max(0, Math.min(this.#baseMinimumDelayMs, this.#minimumDelayUpperBound()));
		this.#effectiveMinimumDelayMs = Math.max(this.#minimumDelayMs, base);
	}

	// Leave a quarter of the buffer free above the target delay.
	#bufferDelayLimitMs() {
		return Math.trunc((3 * this.#maxPacketsInBuffer * this.#packetLengthMs) / 4);
	}

	#minimumDelayUpperBound() {
		const bufferLimit = this.#bufferDelayLimitMs();
		const maximum = this.#maximumDelayMs > 0 ? this.#maximumDelayMs : MAX_BASE_MINIMUM_DELAY_MS;
		return Math.min(maximum, bufferLimit > 0 ? bufferLimit : MAX_BASE_MINIMUM_DELAY_MS);
	}
}
