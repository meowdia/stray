// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-License-Identifier: MIT OR Apache-2.0

import type { AudioDecoder, EncodedAudioFrame, ParseResult } from "./audio-decoder.ts";
import type { NetEq } from "./neteq.ts";
import type { Decoder } from "./stray.ts";

export const MAX_FRAME_MS = 120;

export interface DecoderPacket<P> {
	payload: P;
	period: number;
	// The frame's unrounded start is origin + index * period.
	origin: number;
	index: number;
	dtx: boolean;
	redundancy: number;
}

export function createDecoderAdapter<P>(
	decoder: Decoder<P>,
	sampleRateHz: number,
	channels: number,
	blockSamples: number,
	engine: NetEq<DecoderPacket<P>>,
): AudioDecoder<DecoderPacket<P>> {
	const encodedFrame = (
		produce: () => readonly Float32Array[] | undefined,
		samples: number,
		dtx: boolean,
	): EncodedAudioFrame => ({
		duration: samples,
		isDtxPacket: dtx,
		decode(out) {
			const audio = produce();
			if (!audio) {
				return undefined;
			}
			const length = channelLength(audio, channels, out.length, "decode");
			interleave(audio, out);
			return { numDecodedSamples: length * channels, speechType: dtx ? "comfortNoise" : "speech" };
		},
	});

	const adapter: AudioDecoder<DecoderPacket<P>> = {
		sampleRateHz,
		channels,
		parsePayload(entry, timestamp) {
			const results: ParseResult[] = [];
			const { origin, index, period } = entry;
			const start = Math.round(origin + index * period);
			if (entry.redundancy > 0 && decoder.recover) {
				const age = (back: number) => start - Math.round(origin + (index - back) * period);
				for (const back of engine.missingFrameOffsets(timestamp, period, entry.redundancy, age)) {
					const ageSamples = age(back);
					results.push({
						timestamp: (timestamp - ageSamples) >>> 0,
						priority: back,
						frame: encodedFrame(() => decoder.recover?.(entry.payload, back), ageSamples - age(back - 1), false),
					});
				}
			}
			results.push({
				timestamp,
				priority: 0,
				frame: encodedFrame(
					() => decoder.decode(entry.payload),
					Math.round(origin + (index + 1) * period) - start,
					entry.dtx,
				),
			});
			return results;
		},
		decodeWithoutPacket(out) {
			const noise = decoder.comfortNoise?.(blockSamples);
			const length = noise ? channelLength(noise, channels, out.length, "comfortNoise") : 0;
			if (noise && length > 0) {
				interleave(noise, out);
				return { numDecodedSamples: length * channels, speechType: "comfortNoise" };
			}
			out.fill(0, 0, blockSamples * channels);
			return { numDecodedSamples: blockSamples * channels, speechType: "comfortNoise" };
		},
		reset() {
			decoder.reset?.();
		},
	};
	if (decoder.conceal) {
		const conceal = decoder.conceal.bind(decoder);
		adapter.generatePlc = (samples) => {
			const audio = conceal(samples);
			if (!audio) {
				return undefined;
			}
			const length = channelLength(audio, channels, Number.POSITIVE_INFINITY, "conceal");
			if (length < samples) {
				throw new RangeError(`conceal must return at least the ${samples} samples per channel asked for`);
			}
			const out = new Int16Array(length * channels);
			interleave(audio, out);
			return out;
		};
	}
	return adapter;
}

function channelLength(audio: readonly Float32Array[], channels: number, capacity: number, method: string) {
	const length = audio[0]?.length ?? 0;
	if (audio.length !== channels || audio.some((channel) => channel.length !== length)) {
		throw new RangeError(`${method} must return ${channels} channel(s), all the same length`);
	}
	if (length * channels > capacity) {
		throw new RangeError(`${method} returned more audio than fits in ${MAX_FRAME_MS} ms`);
	}
	return length;
}

function interleave(audio: readonly Float32Array[], out: Int16Array) {
	const channels = audio.length;
	audio.forEach((samples, channel) => {
		for (let i = 0; i < samples.length; i++) {
			const pcm = Math.round((samples[i] as number) * 32768);
			out[i * channels + channel] = Math.min(32767, Math.max(-32768, pcm));
		}
	});
}
