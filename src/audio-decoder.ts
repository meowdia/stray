// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2016 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc api/audio_codecs/audio_decoder.h.

export type SpeechType = "speech" | "comfortNoise";

export interface DecodeResult {
	// Total interleaved samples across all channels.
	numDecodedSamples: number;
	speechType: SpeechType;
}

export interface EncodedAudioFrame {
	// Samples per channel, or zero if the duration is unknown.
	readonly duration: number;
	readonly isDtxPacket: boolean;
	// Writes interleaved PCM into the supplied buffer.
	decode(decoded: Int16Array): DecodeResult | undefined;
}

export interface ParseResult {
	timestamp: number;
	// Zero for primary audio. Lower values take precedence among redundant frames.
	priority: number;
	frame: EncodedAudioFrame;
}

export interface AudioDecoder<P = Uint8Array> {
	readonly sampleRateHz: number;
	readonly channels: number;
	// Redundant frames carry the timestamp of the missing audio they can replace.
	parsePayload(payload: P, timestamp: number): ParseResult[];
	decodeWithoutPacket?(decoded: Int16Array): DecodeResult | undefined;
	// Return interleaved PCM with at least the requested samples per channel, or defer concealment to NetEq.
	generatePlc?(requestedSamplesPerChannel: number): Int16Array | undefined;
	// Enables decodePlc before a merge.
	readonly hasDecodePlc?: boolean;
	decodePlc?(numFrames: number, decoded: Int16Array): number;
	reset(): void;
	// Zero indicates that the codec has no error to report.
	errorCode?(): number;
}
