// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2011 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc common_audio/signal_processing and
// common_audio/third_party/spl_sqrt_floor/spl_sqrt_floor.c.

export const WORD16_MAX = 32767;
export const WORD16_MIN = -32768;
export const WORD32_MAX = 0x7fffffff;
export const WORD32_MIN = -0x80000000;

export function toInt16(value: number) {
	return (value << 16) >> 16;
}

// Extends a subarray backwards into its backing buffer to include filter history.
// A copied slice has no prefix and raises RangeError if history is required.
export function behind(view: Int16Array, samples: number): Int16Array {
	if (samples <= 0) {
		return view;
	}
	if (view.byteOffset < 2 * samples) {
		throw new RangeError(`Reads ${samples} samples before the start of a buffer that has ${view.byteOffset / 2}`);
	}
	return new Int16Array(view.buffer, view.byteOffset - 2 * samples, view.length + samples);
}

export function countLeadingZeros32(n: number) {
	return Math.clz32(n);
}

export function satW32ToW16(value32: number) {
	if (value32 > 32767) {
		return 32767;
	}
	if (value32 < -32768) {
		return -32768;
	}
	return toInt16(value32);
}

export function addSatW32(a: number, b: number) {
	const sum = (a + b) | 0;
	if (a < 0 === b < 0 && a < 0 !== sum < 0) {
		return sum < 0 ? WORD32_MAX : WORD32_MIN;
	}
	return sum;
}

export function subSatW32(a: number, b: number) {
	const diff = (a - b) | 0;
	if (a < 0 !== b < 0 && a < 0 !== diff < 0) {
		return diff < 0 ? WORD32_MAX : WORD32_MIN;
	}
	return diff;
}

export function addSatW16(a: number, b: number) {
	return satW32ToW16(a + b);
}

export function subSatW16(var1: number, var2: number) {
	return satW32ToW16(var1 - var2);
}

export function getSizeInBits(n: number) {
	return 32 - Math.clz32(n);
}

// The number of steps `a` can be shifted left without overflow, or 0 if `a` is 0.
export function normW32(a: number) {
	return a === 0 ? 0 : Math.clz32(a < 0 ? ~a : a) - 1;
}

export function normU32(a: number) {
	return a === 0 ? 0 : Math.clz32(a);
}

export function normW16(a: number) {
	return a === 0 ? 0 : Math.clz32(a < 0 ? ~a : a) - 17;
}

export function mulAccumW16(a: number, b: number, c: number) {
	return (a * b + c) | 0;
}

export function absW16(a: number) {
	return a >= 0 ? a : -a;
}

// INT32_MIN wraps to itself in signed 32-bit arithmetic.
export function absW32(a: number) {
	return a >= 0 ? a : -a | 0;
}

export function shiftW32(x: number, c: number) {
	return c >= 0 ? x << c : x >> -c;
}

export function memSetW16(vector: Int16Array, setValue: number, length: number) {
	vector.fill(setValue, 0, length);
}

export function maxAbsValueW16(vector: Int16Array, length: number) {
	let maximum = 0;
	for (let i = 0; i < length; i++) {
		const absolute = Math.abs(vector[i] ?? 0);
		if (absolute > maximum) {
			maximum = absolute;
		}
	}
	return Math.min(maximum, WORD16_MAX);
}

export function maxAbsValueW32(vector: Int32Array, length: number) {
	let maximum = 0;
	for (let i = 0; i < length; i++) {
		const absolute = Math.abs(vector[i] ?? 0);
		if (absolute > maximum) {
			maximum = absolute;
		}
	}
	return Math.min(maximum, WORD32_MAX);
}

export function minMaxW16(vector: Int16Array, length: number) {
	let minimum = WORD16_MAX;
	let maximum = WORD16_MIN;
	for (let i = 0; i < length; i++) {
		const value = vector[i] ?? 0;
		if (value < minimum) {
			minimum = value;
		}
		if (value > maximum) {
			maximum = value;
		}
	}
	return { minVal: minimum, maxVal: maximum };
}

// The element with the largest absolute value, which may be negative.
export function maxAbsElementW16(vector: Int16Array, length: number) {
	const { minVal, maxVal } = minMaxW16(vector, length);
	if (minVal === maxVal || minVal < -maxVal) {
		return minVal;
	}
	return maxVal;
}

export function maxIndexW16(vector: Int16Array, length: number) {
	let index = 0;
	let maximum = WORD16_MIN;
	for (let i = 0; i < length; i++) {
		const value = vector[i] ?? 0;
		if (value > maximum) {
			maximum = value;
			index = i;
		}
	}
	return index;
}

export function maxIndexW32(vector: Int32Array, length: number) {
	let index = 0;
	let maximum = WORD32_MIN;
	for (let i = 0; i < length; i++) {
		const value = vector[i] ?? 0;
		if (value > maximum) {
			maximum = value;
			index = i;
		}
	}
	return index;
}

export function vectorBitShiftW16(outVector: Int16Array, length: number, inVector: Int16Array, rightShifts: number) {
	if (rightShifts > 0) {
		for (let i = 0; i < length; i++) {
			outVector[i] = (inVector[i] ?? 0) >> rightShifts;
		}
	} else {
		const gain = 1 << -rightShifts;
		for (let i = 0; i < length; i++) {
			outVector[i] = Math.imul(inVector[i] ?? 0, gain);
		}
	}
}

export function vectorBitShiftW32ToW16(
	outVector: Int16Array,
	length: number,
	inVector: Int32Array,
	rightShifts: number,
) {
	if (rightShifts >= 0) {
		for (let i = 0; i < length; i++) {
			outVector[i] = satW32ToW16((inVector[i] ?? 0) >> rightShifts);
		}
	} else {
		const leftShifts = -rightShifts;
		for (let i = 0; i < length; i++) {
			outVector[i] = satW32ToW16((inVector[i] ?? 0) << leftShifts);
		}
	}
}

export function scaleAndAddVectorsWithRound(
	inVector1: Int16Array,
	inVector1Scale: number,
	inVector2: Int16Array,
	inVector2Scale: number,
	rightShifts: number,
	outVector: Int16Array,
	length: number,
) {
	const roundValue = (1 << rightShifts) >> 1;
	if (length === 0 || rightShifts < 0) {
		return -1;
	}
	for (let i = 0; i < length; i++) {
		outVector[i] =
			(Math.imul(inVector1[i] ?? 0, inVector1Scale) + Math.imul(inVector2[i] ?? 0, inVector2Scale) + roundValue) >>
			rightShifts;
	}
	return 0;
}

export function affineTransformVector(
	outVector: Int16Array,
	inVector: Int16Array,
	gain: number,
	addConstant: number,
	rightShifts: number,
	vectorLength: number,
) {
	for (let i = 0; i < vectorLength; i++) {
		outVector[i] = satW32ToW16((Math.imul(inVector[i] ?? 0, gain) + addConstant) >> rightShifts);
	}
}

// `num` / `den`, truncated, or 0x7fffffff when `den` is 0.
export function divW32W16(num: number, den: number) {
	if (den !== 0) {
		return Math.trunc(num / den) | 0;
	}
	return WORD32_MAX;
}

// Q31 quotient with the denominator split into denHi (Q15) and denLow (Q30).
export function divW32HiLow(num: number, denHi: number, denLow: number) {
	const approx = toInt16(divW32W16(0x1fffffff, denHi));
	let tmpW32 = ((Math.imul(denHi, approx) << 1) + ((Math.imul(denLow, approx) >> 15) << 1)) | 0;
	tmpW32 = (0x7fffffff - tmpW32) | 0;
	let tmpHi = tmpW32 >> 16;
	let tmpLow = (tmpW32 - (tmpHi << 16)) >> 1;
	tmpW32 = (Math.imul(tmpHi, approx) + (Math.imul(tmpLow, approx) >> 15)) << 1;
	tmpHi = tmpW32 >> 16;
	tmpLow = (tmpW32 - (tmpHi << 16)) >> 1;
	const numHi = num >> 16;
	const numLow = (num - (numHi << 16)) >> 1;
	tmpW32 = Math.imul(numHi, tmpHi) + (Math.imul(numHi, tmpLow) >> 15) + (Math.imul(numLow, tmpHi) >> 15);
	return tmpW32 << 3;
}

export function sqrtFloor(value: number) {
	let root = 0;
	for (let n = 15; n >= 0; n--) {
		const try1 = root + (1 << n);
		if (value >= try1 << n) {
			value -= try1 << n;
			root |= 2 << n;
		}
	}
	return root >> 1;
}

// Each product is shifted before accumulation. Negative lag steps read samples before seq2.
export function crossCorrelation(
	crossCorrelation: Int32Array,
	seq1: Int16Array,
	seq2: Int16Array,
	dimSeq: number,
	dimCrossCorrelation: number,
	rightShifts: number,
	stepSeq2: number,
) {
	const back = stepSeq2 < 0 && dimCrossCorrelation > 0 ? -stepSeq2 * (dimCrossCorrelation - 1) : 0;
	const s2 = behind(seq2, back);
	let start = back;
	for (let i = 0; i < dimCrossCorrelation; i++) {
		let corr = 0;
		for (let j = 0; j < dimSeq; j++) {
			corr = (corr + (Math.imul(seq1[j] ?? 0, s2[start + j] ?? 0) >> rightShifts)) | 0;
		}
		start += stepSeq2;
		crossCorrelation[i] = corr;
	}
}

export function dotProductWithScale(vector1: Int16Array, vector2: Int16Array, length: number, scaling: number) {
	let sum = 0;
	for (let i = 0; i < length; i++) {
		sum += Math.imul(vector1[i] ?? 0, vector2[i] ?? 0) >> scaling;
	}
	return Math.min(Math.max(sum, WORD32_MIN), WORD32_MAX);
}

// Applies a Q12 FIR filter and decimates by factor, starting at delay.
// The input view needs max(0, coefficientsLength - 1 - delay) samples of history.
export function downsampleFast(
	dataIn: Int16Array,
	dataInLength: number,
	dataOut: Int16Array,
	dataOutLength: number,
	coefficients: Int16Array,
	coefficientsLength: number,
	factor: number,
	delay: number,
) {
	const endpos = delay + factor * (dataOutLength - 1) + 1;
	if (dataOutLength === 0 || coefficientsLength === 0 || dataInLength < endpos) {
		return -1;
	}
	const back = Math.max(0, coefficientsLength - 1 - delay);
	const input = behind(dataIn, back);
	let k = 0;
	for (let i = delay + back; i < endpos + back; i += factor) {
		let outS32 = 2048;
		for (let j = 0; j < coefficientsLength; j++) {
			outS32 = (outS32 + Math.imul(coefficients[j] ?? 0, input[i - j] ?? 0)) | 0;
		}
		dataOut[k++] = satW32ToW16(outS32 >> 12);
	}
	return 0;
}

// All-pole Q12 filter. The coefficientsLength - 1 samples preceding dataOut hold its state.
export function filterARFastQ12(
	dataIn: Int16Array,
	dataOut: Int16Array,
	coefficients: Int16Array,
	coefficientsLength: number,
	dataLength: number,
) {
	const order = coefficientsLength - 1;
	const out = behind(dataOut, order);
	const coefficient0 = coefficients[0] ?? 0;
	for (let i = 0; i < dataLength; i++) {
		let sum = 0;
		for (let j = order; j > 0; j--) {
			sum += Math.imul(coefficients[j] ?? 0, out[order + i - j] ?? 0);
		}
		let output = Math.imul(coefficient0, dataIn[i] ?? 0) - sum;
		output = Math.min(Math.max(output, -134217728), 134215679);
		out[order + i] = (output + 2048) >> 12;
	}
}

// A moving-average filter in Q12. Reads `bLength` - 1 samples before `inPtr`.
export function filterMAFastQ12(inPtr: Int16Array, outPtr: Int16Array, B: Int16Array, bLength: number, length: number) {
	const back = Math.max(0, bLength - 1);
	const input = behind(inPtr, back);
	for (let i = 0; i < length; i++) {
		let o = 0;
		for (let j = 0; j < bLength; j++) {
			o += Math.imul(B[j] ?? 0, input[back + i - j] ?? 0);
		}
		o = Math.min(Math.max(o, -134217728), 134215679);
		outPtr[i] = (o + 2048) >> 12;
	}
}

const LEVINSON_MAX_ORDER = 20;

// Split Q31 into a Q15 high word and the next 15 bits.
function hi16(x: number) {
	return x >> 16;
}

function lotoInt16(x: number, hi: number) {
	return (x - (hi << 16)) >> 1;
}

// Writes Q12 LPC coefficients and Q15 reflection coefficients. Returns 1 for a stable
// filter or 0 on instability, leaving the partial reflection coefficients in place.
export function levinsonDurbin(autoCorr: Int32Array, lpcCoef: Int16Array, reflCoef: Int16Array, order: number) {
	const R = autoCorr;
	const rHi = new Int16Array(LEVINSON_MAX_ORDER + 1);
	const rLow = new Int16Array(LEVINSON_MAX_ORDER + 1);
	const aHi = new Int16Array(LEVINSON_MAX_ORDER + 1);
	const aLow = new Int16Array(LEVINSON_MAX_ORDER + 1);
	const aUpdHi = new Int16Array(LEVINSON_MAX_ORDER + 1);
	const aUpdLow = new Int16Array(LEVINSON_MAX_ORDER + 1);

	let norm = normW32(R[0] ?? 0);
	for (let i = 0; i <= order; ++i) {
		const temp = (R[i] ?? 0) << norm;
		const hi = hi16(temp);
		rHi[i] = hi;
		rLow[i] = lotoInt16(temp, hi);
	}

	// K = A[1] = -R[1] / R[0]
	let temp2W32 = (R[1] ?? 0) << norm;
	let temp3W32 = absW32(temp2W32);
	let temp1W32 = divW32HiLow(temp3W32, rHi[0] ?? 0, rLow[0] ?? 0);
	if (temp2W32 > 0) {
		temp1W32 = -temp1W32 | 0;
	}

	let kHi = hi16(temp1W32);
	let kLow = lotoInt16(temp1W32, kHi);
	reflCoef[0] = kHi;

	temp1W32 >>= 4;
	aHi[1] = hi16(temp1W32);
	aLow[1] = lotoInt16(temp1W32, aHi[1] ?? 0);

	// Alpha = R[0] * (1-K^2)
	temp1W32 = (((Math.imul(kHi, kLow) >> 14) + Math.imul(kHi, kHi)) * 2) | 0;
	temp1W32 = absW32(temp1W32);
	temp1W32 = (0x7fffffff - temp1W32) | 0;
	let tmpHi = hi16(temp1W32);
	let tmpLow = lotoInt16(temp1W32, tmpHi);

	const r0Hi = rHi[0] ?? 0;
	const r0Low = rLow[0] ?? 0;
	temp1W32 = (Math.imul(r0Hi, tmpHi) + (Math.imul(r0Hi, tmpLow) >> 15) + (Math.imul(r0Low, tmpHi) >> 15)) << 1;

	let alphaExp = normW32(temp1W32);
	temp1W32 <<= alphaExp;
	let alphaHi = hi16(temp1W32);
	let alphaLow = lotoInt16(temp1W32, alphaHi);

	for (let i = 2; i <= order; i++) {
		// temp1W32 = R[i] + sum of R[j] * A[i-j] for j = 1..i-1, in Q31.
		temp1W32 = 0;
		for (let j = 1; j < i; j++) {
			const rj = rHi[j] ?? 0;
			const rjLow = rLow[j] ?? 0;
			const a = aHi[i - j] ?? 0;
			const aL = aLow[i - j] ?? 0;
			temp1W32 = (temp1W32 + Math.imul(rj, a) * 2 + ((Math.imul(rj, aL) >> 15) + (Math.imul(rjLow, a) >> 15)) * 2) | 0;
		}
		temp1W32 = Math.imul(temp1W32, 16);
		temp1W32 = (temp1W32 + ((rHi[i] ?? 0) << 16) + ((rLow[i] ?? 0) << 1)) | 0;

		temp2W32 = absW32(temp1W32);
		temp3W32 = divW32HiLow(temp2W32, alphaHi, alphaLow);
		if (temp1W32 > 0) {
			temp3W32 = -temp3W32 | 0;
		}

		norm = normW32(temp3W32);
		if (alphaExp <= norm || temp3W32 === 0) {
			temp3W32 = Math.imul(temp3W32, 1 << alphaExp);
		} else if (temp3W32 > 0) {
			temp3W32 = WORD32_MAX;
		} else {
			temp3W32 = WORD32_MIN;
		}

		kHi = hi16(temp3W32);
		kLow = lotoInt16(temp3W32, kHi);
		reflCoef[i - 1] = kHi;

		if (absW16(kHi) > 32750) {
			return 0;
		}

		// Anew[j] = A[j] + K * A[i-j] for j = 1..i-1, and Anew[i] = K.
		for (let j = 1; j < i; j++) {
			const a = aHi[i - j] ?? 0;
			const aL = aLow[i - j] ?? 0;
			temp1W32 = ((aHi[j] ?? 0) << 16) + ((aLow[j] ?? 0) << 1);
			temp1W32 = (temp1W32 + (Math.imul(kHi, a) + (Math.imul(kHi, aL) >> 15) + (Math.imul(kLow, a) >> 15)) * 2) | 0;
			const hi = hi16(temp1W32);
			aUpdHi[j] = hi;
			aUpdLow[j] = lotoInt16(temp1W32, hi);
		}

		temp3W32 >>= 4;
		const hi = hi16(temp3W32);
		aUpdHi[i] = hi;
		aUpdLow[i] = lotoInt16(temp3W32, hi);

		// Alpha = Alpha * (1-K^2)
		temp1W32 = (((Math.imul(kHi, kLow) >> 14) + Math.imul(kHi, kHi)) * 2) | 0;
		temp1W32 = absW32(temp1W32);
		temp1W32 = (0x7fffffff - temp1W32) | 0;
		tmpHi = hi16(temp1W32);
		tmpLow = lotoInt16(temp1W32, tmpHi);
		temp1W32 =
			(Math.imul(alphaHi, tmpHi) + (Math.imul(alphaHi, tmpLow) >> 15) + (Math.imul(alphaLow, tmpHi) >> 15)) << 1;

		norm = normW32(temp1W32);
		temp1W32 <<= norm;
		alphaHi = hi16(temp1W32);
		alphaLow = lotoInt16(temp1W32, alphaHi);
		alphaExp = toInt16(alphaExp + norm);

		for (let j = 1; j <= i; j++) {
			aHi[j] = aUpdHi[j] ?? 0;
			aLow[j] = aUpdLow[j] ?? 0;
		}
	}

	lpcCoef[0] = 4096;
	for (let i = 1; i <= order; i++) {
		const temp = ((aHi[i] ?? 0) << 16) + ((aLow[i] ?? 0) << 1);
		lpcCoef[i] = ((temp * 2 + 32768) | 0) >> 16;
	}
	return 1;
}
