// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2016 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc api/neteq/tick_timer.cc.

export class Stopwatch {
	readonly #tickTimer: TickTimer;
	readonly #startTick: number;

	constructor(tickTimer: TickTimer) {
		this.#tickTimer = tickTimer;
		this.#startTick = tickTimer.ticks;
	}

	get elapsedTicks() {
		return this.#tickTimer.ticks - this.#startTick;
	}

	get elapsedMs() {
		return (this.#tickTimer.ticks - this.#startTick) * this.#tickTimer.msPerTick;
	}
}

export class Countdown {
	readonly #stopwatch: Stopwatch;
	readonly #ticksToCount: number;

	constructor(tickTimer: TickTimer, ticksToCount: number) {
		this.#stopwatch = tickTimer.getNewStopwatch();
		this.#ticksToCount = ticksToCount;
	}

	get finished() {
		return this.#stopwatch.elapsedTicks >= this.#ticksToCount;
	}
}

export class TickTimer {
	#ticks = 0;
	readonly #msPerTick: number;

	constructor(msPerTick = 10) {
		if (!(msPerTick > 0)) {
			throw new RangeError("A tick must be longer than 0 ms");
		}
		this.#msPerTick = msPerTick;
	}

	increment(ticks = 1) {
		this.#ticks += ticks;
	}

	get ticks() {
		return this.#ticks;
	}

	get msPerTick() {
		return this.#msPerTick;
	}

	now() {
		return this.#ticks * this.#msPerTick;
	}

	getNewStopwatch() {
		return new Stopwatch(this);
	}

	getNewCountdown(ticksToCount: number) {
		return new Countdown(this, ticksToCount);
	}
}
