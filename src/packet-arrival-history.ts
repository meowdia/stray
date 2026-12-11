// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2022 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/packet_arrival_history.cc.

import type { Clock } from "./clock.ts";
import { SeqNumUnwrapper } from "./sequence-number-unwrapper.ts";

interface PacketArrival {
	rtpTimestamp: number;
	arrivalTimestamp: number;
	lengthSamples: number;
}

const lateness = (packet: PacketArrival) => packet.arrivalTimestamp - packet.rtpTimestamp;

export class PacketArrivalHistory {
	readonly #clock: Clock;
	readonly #windowMs: number;
	#sampleRateKhz = 0;
	readonly #timestampUnwrapper = new SeqNumUnwrapper(2 ** 32);
	readonly #history: PacketArrival[] = [];
	// Monotonic queues of in-order arrivals. The head of each queue holds the current extreme.
	readonly #minArrivals: PacketArrival[] = [];
	readonly #maxArrivals: PacketArrival[] = [];

	constructor(clock: Clock, windowMs: number) {
		this.#clock = clock;
		this.#windowMs = windowMs;
	}

	set sampleRate(hz: number) {
		this.#sampleRateKhz = hz / 1000;
	}

	get size() {
		return this.#history.length;
	}

	insert(rtpTimestamp: number, lengthSamples: number) {
		const arrivalTimestamp = this.#now();
		const packet = { rtpTimestamp: this.#timestampUnwrapper.unwrap(rtpTimestamp), arrivalTimestamp, lengthSamples };
		if (this.#isObsolete(packet)) {
			return false;
		}
		let index = this.#history.length;
		while (index > 0 && (this.#history[index - 1]?.rtpTimestamp ?? 0) > packet.rtpTimestamp) {
			index--;
		}
		const previous = this.#history[index - 1];
		if (
			previous &&
			previous.rtpTimestamp <= packet.rtpTimestamp &&
			previous.rtpTimestamp + previous.lengthSamples >= packet.rtpTimestamp + packet.lengthSamples
		) {
			return false;
		}
		if (previous?.rtpTimestamp === packet.rtpTimestamp) {
			// Accept a longer packet with the same timestamp while retaining the original history entry.
			return true;
		}
		this.#history.splice(index, 0, packet);
		if (index !== this.#history.length - 1) {
			return true;
		}
		for (let oldest = this.#history[0]; oldest && this.#isObsolete(oldest); oldest = this.#history[0]) {
			if (oldest === this.#minArrivals[0]) {
				this.#minArrivals.shift();
			}
			if (oldest === this.#maxArrivals[0]) {
				this.#maxArrivals.shift();
			}
			this.#history.shift();
		}
		for (
			let last = this.#minArrivals.at(-1);
			last && lateness(packet) <= lateness(last);
			last = this.#minArrivals.at(-1)
		) {
			this.#minArrivals.pop();
		}
		for (
			let last = this.#maxArrivals.at(-1);
			last && lateness(packet) >= lateness(last);
			last = this.#maxArrivals.at(-1)
		) {
			this.#maxArrivals.pop();
		}
		this.#minArrivals.push(packet);
		this.#maxArrivals.push(packet);
		return true;
	}

	reset() {
		this.#history.length = 0;
		this.#minArrivals.length = 0;
		this.#maxArrivals.length = 0;
		this.#timestampUnwrapper.reset();
	}

	getDelayMs(rtpTimestamp: number) {
		const unwrapped = this.#timestampUnwrapper.peekUnwrap(rtpTimestamp);
		return this.#delayMs(unwrapped, this.#now());
	}

	getMaxDelayMs() {
		const slowest = this.#maxArrivals[0];
		return slowest ? this.#delayMs(slowest.rtpTimestamp, slowest.arrivalTimestamp) : 0;
	}

	isNewestRtpTimestamp(rtpTimestamp: number) {
		const newest = this.#history.at(-1);
		return !newest || this.#timestampUnwrapper.peekUnwrap(rtpTimestamp) === newest.rtpTimestamp;
	}

	#now() {
		return Math.round(this.#clock.now() * this.#sampleRateKhz);
	}

	#delayMs(rtpTimestamp: number, arrivalTimestamp: number) {
		const fastest = this.#minArrivals[0];
		if (!fastest) {
			return 0;
		}
		// Truncate each timestamp separately, including negative timestamps across an RTP wrap.
		const ms = (samples: number) => Math.trunc(samples / this.#sampleRateKhz);
		return Math.max(
			ms(arrivalTimestamp) - ms(fastest.arrivalTimestamp) - (ms(rtpTimestamp) - ms(fastest.rtpTimestamp)),
			0,
		);
	}

	#isObsolete(packet: PacketArrival) {
		const newest = this.#history.at(-1);
		return newest !== undefined && packet.rtpTimestamp + this.#windowMs * this.#sampleRateKhz < newest.rtpTimestamp;
	}
}
