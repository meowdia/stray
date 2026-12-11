// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2012 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc modules/audio_coding/neteq/dsp_helper.cc.

import { AudioMultiVector } from "./audio-multi-vector.ts";
import { AudioVector } from "./audio-vector.ts";
import { behind, downsampleFast, maxIndexW16, satW32ToW16, toInt16, WORD32_MAX } from "./spl.ts";

export interface WritableArray {
	[index: number]: number;
}

// Parabolic interpolation coefficients in steps of 1/16 of a 4 kHz sample.
// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/dsp_helper.cc#27
const PARABOLA_COEFFICIENTS: readonly (readonly [number, number, number])[] = [
	[120, 32, 64],
	[140, 44, 75],
	[150, 50, 80],
	[160, 57, 85],
	[180, 72, 96],
	[200, 89, 107],
	[210, 98, 112],
	[220, 108, 117],
	[240, 128, 128],
	[260, 150, 139],
	[270, 162, 144],
	[280, 174, 149],
	[300, 200, 160],
	[320, 228, 171],
	[330, 242, 176],
	[340, 257, 181],
	[360, 288, 192],
];

// Q12 low-pass filter coefficients for downsampling to 4 kHz.
// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/dsp_helper.cc#39
const DOWNSAMPLE_8KHZ_TBL = Int16Array.of(1229, 1638, 1229);
const DOWNSAMPLE_16KHZ_TBL = Int16Array.of(614, 819, 1229, 819, 614);
const DOWNSAMPLE_32KHZ_TBL = Int16Array.of(584, 512, 625, 667, 625, 512, 584);
const DOWNSAMPLE_48KHZ_TBL = Int16Array.of(1019, 390, 427, 440, 427, 390, 1019);

const downsampleFilters: Readonly<Partial<Record<number, Int16Array>>> = {
	8000: DOWNSAMPLE_8KHZ_TBL,
	16000: DOWNSAMPLE_16KHZ_TBL,
	32000: DOWNSAMPLE_32KHZ_TBL,
	48000: DOWNSAMPLE_48KHZ_TBL,
};

export function downsampleFilter(sampleRateHz: number) {
	return downsampleFilters[sampleRateHz];
}

// 441 input samples span exactly 40 analysis samples. A Blackman-windowed sinc
// with a 1.55 kHz cutoff suppresses content above the analysis Nyquist frequency.
const FIR_PHASES = 40;
const FIR_RADIUS = 80;
let fractionalFir: Float64Array | undefined;

export function get44100AnalysisFilter() {
	if (fractionalFir) {
		return fractionalFir;
	}
	const taps = 2 * FIR_RADIUS;
	const coefficients = new Float64Array(FIR_PHASES * taps);
	const cutoff = (2 * 1550) / 44100;
	for (let phase = 0; phase < FIR_PHASES; ++phase) {
		const base = phase * taps;
		let sum = 0;
		for (let tap = 0; tap < taps; ++tap) {
			const x = tap - (FIR_RADIUS - 1) - phase / FIR_PHASES;
			const angle = (Math.PI * x) / FIR_RADIUS;
			const window = 0.42 + 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle);
			const sinc = x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
			coefficients[base + tap] = sinc * window;
			sum += sinc * window;
		}
		// All phases preserve DC, including at the endpoints of a constant signal.
		for (let tap = 0; tap < taps; ++tap) {
			coefficients[base + tap] = (coefficients[base + tap] ?? 0) / sum;
		}
	}
	fractionalFir = coefficients;
	return coefficients;
}

// firstCenter is a native sample position, rounded to 1/40 of a sample. Each
// subsequent center advances by exactly 441/40 samples. Extend the first and
// last samples where the symmetric FIR overlaps the boundary of this window.
export function downsample44100To4kHz(
	input: Int16Array,
	inputLength: number,
	output: Int16Array,
	outputLength: number,
	firstCenter = 0,
) {
	let position = Math.round(firstCenter * FIR_PHASES);
	if (
		outputLength <= 0 ||
		outputLength > output.length ||
		inputLength > input.length ||
		position < 0 ||
		position + (outputLength - 1) * 441 >= inputLength * FIR_PHASES
	) {
		return -1;
	}
	const coefficients = get44100AnalysisFilter();
	const taps = 2 * FIR_RADIUS;
	for (let i = 0; i < outputLength; ++i, position += 441) {
		const base = (position % FIR_PHASES) * taps;
		const start = Math.floor(position / FIR_PHASES) - (FIR_RADIUS - 1);
		let value = 0;
		for (let tap = 0; tap < taps; ++tap) {
			const index = Math.max(0, Math.min(inputLength - 1, start + tap));
			value += (input[index] ?? 0) * (coefficients[base + tap] ?? 0);
		}
		output[i] = satW32ToW16(Math.round(value));
	}
	return 0;
}

// Gain is Q14. The per-sample increment is Q20.
function rampSignal(input: Int16Array, length: number, factor: number, increment: number, output: Int16Array): number;
function rampSignal(signal: Int16Array, length: number, factor: number, increment: number): number;
function rampSignal(signal: AudioVector, startIndex: number, length: number, factor: number, increment: number): number;
function rampSignal(
	signal: AudioMultiVector,
	startIndex: number,
	length: number,
	factor: number,
	increment: number,
): number;
function rampSignal(
	signal: Int16Array | AudioVector | AudioMultiVector,
	offsetOrLength: number,
	lengthOrGain: number,
	gainOrIncrement: number,
	incrementOrOutput?: number | Int16Array,
): number {
	if (typeof incrementOrOutput === "number") {
		const start = offsetOrLength;
		const length = lengthOrGain;
		const gain = gainOrIncrement;
		if (signal instanceof AudioVector) {
			return rampAudioVector(signal, start, length, gain, incrementOrOutput);
		}
		if (signal instanceof AudioMultiVector) {
			if (start + length > signal.size) {
				return gain;
			}
			let endGain = 0;
			for (let channel = 0; channel < signal.channels; ++channel) {
				endGain = rampAudioVector(signal.channel(channel), start, length, gain, incrementOrOutput);
			}
			return endGain;
		}
	} else if (ArrayBuffer.isView(signal)) {
		return rampArray(signal, offsetOrLength, lengthOrGain, gainOrIncrement, incrementOrOutput ?? signal);
	}
	throw new TypeError("Expected a sample buffer for an array ramp or a gain increment for a vector ramp");
}

function rampArray(input: Int16Array, length: number, factor: number, increment: number, output: Int16Array) {
	let factorQ20 = ((factor << 6) + 32) | 0;
	for (let i = 0; i < length; ++i) {
		output[i] = (Math.imul(factor, input[i] ?? 0) + 8192) >> 14;
		factorQ20 = (factorQ20 + increment) | 0;
		factorQ20 = Math.max(factorQ20, 0);
		factor = Math.min(factorQ20 >> 6, 16384);
	}
	return factor;
}

function rampAudioVector(signal: AudioVector, startIndex: number, length: number, factor: number, increment: number) {
	let factorQ20 = ((factor << 6) + 32) | 0;
	for (let i = startIndex; i < startIndex + length; ++i) {
		signal.set(i, (Math.imul(factor, signal.get(i)) + 8192) >> 14);
		factorQ20 = (factorQ20 + increment) | 0;
		factorQ20 = Math.max(factorQ20, 0);
		factor = Math.min(factorQ20 >> 6, 16384);
	}
	return factor;
}

function midpoint(a: number, b: number) {
	return a <= b ? a + ((b - a) >> 1) : a - ((a - b) >> 1);
}

function refinePeak(
	data: Int16Array,
	peak: number,
	edgeIndex: number,
	next: number,
	fsMult: number,
	startLag4k: number,
) {
	const lag = startLag4k + peak;
	if (peak === 0) {
		return { peakIndex: Math.round(lag * 2 * fsMult), peakValue: data[0] ?? 0 };
	}
	if (peak === edgeIndex) {
		const value = data[peak] ?? 0;
		if (value > next) {
			return parabolicFit([data[peak - 1] ?? 0, value, next], fsMult, lag);
		}
		return { peakIndex: Math.round((lag * 2 + 1) * fsMult), peakValue: midpoint(value, next) };
	}
	return parabolicFit(data.subarray(peak - 1, peak + 2), fsMult, lag);
}

function peakDetection(
	data: Int16Array,
	dataLength: number,
	numPeaks: number,
	fsMult: number,
	peakIndex: WritableArray,
	peakValue: WritableArray,
	startLag4k = 0,
) {
	if (dataLength === 0) {
		return;
	}
	// A single-peak search pads the right edge with zero. A multi-peak search uses
	// the last sample as the right neighbor for interpolation.
	const singlePeak = numPeaks === 1;
	const searchLength = singlePeak ? dataLength : dataLength - 1;
	const edgeIndex = searchLength - 1;

	for (let i = 0; i < numPeaks; i++) {
		const peak = maxIndexW16(data, searchLength);
		const next = singlePeak && peak === edgeIndex ? 0 : (data[peak + 1] ?? 0);
		const refined = refinePeak(data.subarray(0, dataLength), peak, edgeIndex, next, fsMult, startLag4k);
		peakIndex[i] = refined.peakIndex;
		peakValue[i] = refined.peakValue;

		if (i !== numPeaks - 1) {
			const minIndex = peak > 2 ? peak - 2 : 0;
			const maxIndex = Math.min(dataLength - 1, peak + 2);
			data.fill(0, minIndex, maxIndex + 1);
		}
	}
}

function parabolicFit(signalPoints: ArrayLike<number>, fsMult: number, peakIndex: number) {
	const p0 = signalPoints[0] ?? 0;
	const p1 = signalPoints[1] ?? 0;
	const p2 = signalPoints[2] ?? 0;
	if (!Number.isInteger(fsMult)) {
		// Fit the vertex in 4 kHz units and round the absolute lag once on the
		// native grid. The integer-rate tables below only represent integer steps.
		const curvature = p0 - 2 * p1 + p2;
		const slope = (p2 - p0) / 2;
		const offset = curvature < 0 ? Math.max(-0.5, Math.min(0.5, -slope / curvature)) : 0;
		return {
			peakIndex: Math.round((peakIndex + offset) * 2 * fsMult),
			peakValue: satW32ToW16(Math.round(p1 + offset * (slope + 0.5 * curvature * offset))),
		};
	}
	// https://webrtc.googlesource.com/src/+/6cf6bcb585b31414aac02377df2bc8fec770d0e8/modules/audio_coding/neteq/dsp_helper.cc#187
	let fitIndex: readonly number[];
	if (fsMult === 1) {
		fitIndex = [0, 8, 16];
	} else if (fsMult === 2) {
		fitIndex = [0, 4, 8, 12, 16];
	} else if (fsMult === 4) {
		fitIndex = [0, 2, 4, 6, 8, 10, 12, 14, 16];
	} else {
		fitIndex = [0, 1, 3, 4, 5, 7, 8, 9, 11, 12, 13, 15, 16];
	}
	const row = (index: number) => PARABOLA_COEFFICIENTS[fitIndex[index] ?? 0] ?? [0, 0, 0];

	const num = p0 * -3 + p1 * 4 - p2;
	const den = p0 + p1 * -2 + p2;
	const temp = num * 120;
	let flag = 1;
	const stp = toInt16(row(fsMult)[0] - row(fsMult - 1)[0]);
	const strt = toInt16(Math.trunc((row(fsMult)[0] + row(fsMult - 1)[0]) / 2));
	let lmt: number;
	if (temp < -den * strt) {
		lmt = toInt16(strt - stp);
		while (flag) {
			if (flag === fsMult || temp > -den * lmt) {
				const coefficients = row(fsMult - flag);
				const peakValue = toInt16(Math.trunc((den * coefficients[1] + num * coefficients[2] + p0 * 256) / 256));
				return { peakIndex: peakIndex * 2 * fsMult - flag, peakValue };
			}
			flag++;
			lmt = toInt16(lmt - stp);
		}
	} else if (temp > -den * (strt + stp)) {
		lmt = toInt16(strt + 2 * stp);
		while (flag) {
			if (flag === fsMult || temp < -den * lmt) {
				const coefficients = row(fsMult + flag);
				const peakValue = toInt16(Math.trunc((den * coefficients[1] + num * coefficients[2] + p0 * 256) / 256));
				return { peakIndex: peakIndex * 2 * fsMult + flag, peakValue };
			}
			flag++;
			lmt = toInt16(lmt + stp);
		}
	}
	return { peakIndex: peakIndex * 2 * fsMult, peakValue: p1 };
}

// The backing buffer must contain maxLag samples before signal.
function minDistortion(signal: Int16Array, minLag: number, maxLag: number, length: number) {
	const history = behind(signal, maxLag);
	let bestIndex = 0;
	let minDistortion = WORD32_MAX;
	for (let i = minLag; i <= maxLag; i++) {
		let sumDiff = 0;
		const offset = maxLag - i;
		for (let j = 0; j < length; j++) {
			sumDiff = (sumDiff + Math.abs((signal[j] ?? 0) - (history[offset + j] ?? 0))) | 0;
		}
		if (sumDiff < minDistortion) {
			minDistortion = sumDiff;
			bestIndex = i;
		}
	}
	return { bestIndex, distortionValue: minDistortion };
}

// The first input starts at mixFactor (Q14) and fades by factorDecrement per sample.
// The two gains sum to one. Returns the first gain for the following sample.
function crossFade(
	input1: Int16Array,
	input2: Int16Array,
	length: number,
	mixFactor: number,
	factorDecrement: number,
	output: Int16Array,
) {
	let factor = toInt16(mixFactor);
	let complementFactor = toInt16(16384 - factor);
	for (let i = 0; i < length; i++) {
		output[i] = (Math.imul(factor, input1[i] ?? 0) + Math.imul(complementFactor, input2[i] ?? 0) + 8192) >> 14;
		factor = toInt16(factor - factorDecrement);
		complementFactor = toInt16(complementFactor + factorDecrement);
	}
	return factor;
}

function unmuteSignal(input: Int16Array, length: number, factor: number, increment: number, output: Int16Array) {
	let factor16b = factor & 0xffff;
	let factor32b = (factor16b << 6) + 32;
	for (let i = 0; i < length; i++) {
		output[i] = (Math.imul(factor16b, input[i] ?? 0) + 8192) >> 14;
		factor32b = Math.max((factor32b + increment) | 0, 0);
		factor16b = Math.min(16384, factor32b >> 6);
	}
	return toInt16(factor16b);
}

function muteSignal(signal: Int16Array, muteSlope: number, length: number) {
	let factor = (16384 << 6) + 32;
	for (let i = 0; i < length; i++) {
		signal[i] = (Math.imul(factor >> 6, signal[i] ?? 0) + 8192) >> 14;
		factor = (factor - muteSlope) | 0;
	}
}

function downsampleTo4kHz(
	input: Int16Array,
	inputLength: number,
	outputLength: number,
	inputRateHz: number,
	compensateDelay: boolean,
	output: Int16Array,
) {
	if (inputRateHz === 44100) {
		// The fractional FIR is centered on each requested sample.
		return downsample44100To4kHz(input, inputLength, output, outputLength);
	}
	const filterCoefficients = downsampleFilter(inputRateHz);
	if (!filterCoefficients) {
		return -1;
	}
	const filterLength = filterCoefficients.length;
	const factor = inputRateHz / 4000;
	const filterDelay = compensateDelay ? (filterLength + 1) / 2 : 0;
	return downsampleFast(
		input.subarray(filterLength - 1),
		inputLength - filterLength + 1,
		output,
		outputLength,
		filterCoefficients,
		filterLength,
		factor,
		filterDelay,
	);
}

export const DspHelper = Object.freeze({
	DOWNSAMPLE_8KHZ_TBL,
	DOWNSAMPLE_16KHZ_TBL,
	DOWNSAMPLE_32KHZ_TBL,
	DOWNSAMPLE_48KHZ_TBL,

	PARABOLA_COEFFICIENTS,

	rampSignal,
	peakDetection,
	parabolicFit,
	minDistortion,
	crossFade,
	unmuteSignal,
	muteSignal,
	downsampleTo4kHz,
});
