// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2016 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/cross_correlation.cc.

import { behind, maxAbsElementW16, normW32, crossCorrelation as splCrossCorrelation } from "./spl.ts";

export function crossCorrelationWithAutoShift(
	sequence1: Int16Array,
	sequence2: Int16Array,
	sequence1Length: number,
	crossCorrelationLength: number,
	crossCorrelationStep: number,
	crossCorrelation: Int32Array,
) {
	const max1 = maxAbsElementW16(sequence1, sequence1Length);
	const sequence2Shift = crossCorrelationStep * (crossCorrelationLength - 1);
	const sequence2Start = sequence2Shift >= 0 ? sequence2 : behind(sequence2, -sequence2Shift);
	const sequence2Length = sequence1Length + Math.abs(sequence2Shift);
	const max2 = maxAbsElementW16(sequence2Start, sequence2Length);

	const maxValue = Math.abs(max1 * max2) * sequence1Length;
	const factor = Math.floor(maxValue / 2 ** 31) | 0;
	const scaling = factor === 0 ? 0 : 31 - normW32(factor);

	splCrossCorrelation(
		crossCorrelation,
		sequence1,
		sequence2,
		sequence1Length,
		crossCorrelationLength,
		scaling,
		crossCorrelationStep,
	);
	return scaling;
}
