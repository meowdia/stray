// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

export interface Clock {
	// Playout time in milliseconds. Advance with the audio consumed, including during burst reads.
	now(): number;
}
