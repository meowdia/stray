// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2022 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc api/numerics/sequence_number_unwrapper.h,
// rtc_base/numerics/sequence_number_util.h and rtc_base/numerics/mod_ops.h.

export class SeqNumUnwrapper {
	readonly #range: number;
	#lastUnwrapped = 0;
	#lastValue: number | undefined;

	constructor(range: number) {
		this.#range = range;
	}

	unwrap(value: number) {
		this.#lastUnwrapped = this.#unwrap(value);
		this.#lastValue = value;
		return this.#lastUnwrapped;
	}

	peekUnwrap(value: number) {
		return this.#unwrap(value);
	}

	reset() {
		this.#lastUnwrapped = 0;
		this.#lastValue = undefined;
	}

	#unwrap(value: number) {
		const previous = this.#lastValue;
		if (previous === undefined) {
			return value;
		}
		const forward = previous <= value ? value - previous : this.#range - (previous - value);
		const halfRange = Math.trunc(this.#range / 2);
		// At exactly half an even range, the larger sequence number wins the tie.
		const ahead = this.#range % 2 === 0 && forward === halfRange ? value > previous : forward <= halfRange;
		return this.#lastUnwrapped + (ahead ? forward : forward - this.#range);
	}
}
