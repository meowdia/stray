<!-- SPDX-FileCopyrightText: 2026 Meowdia Community -->
<!-- SPDX-License-Identifier: MIT OR Apache-2.0 -->

<br>
<h1 align="center">
  stray
</h1>
<h4 align="center">stray is an audio jitter buffer and playout engine for the web.</h4>
<p align="center">
    <img src="https://img.shields.io/badge/Meowdia-stray-gray.svg?longCache=true&colorB=brightgreen" />
    <a href="https://www.npmjs.com/package/@meowdia/stray"><img src="https://img.shields.io/npm/v/@meowdia/stray" /></a>
    <a href="https://discord.gg/vuVHmzEytt"><img src="https://img.shields.io/discord/1572686475009462433?logo=discord&logoColor=white&label=Meowdia&color=%235865F2" /></a>
    <img src="https://img.shields.io/github/actions/workflow/status/meowdia/stray/ci.yaml" />
</p>

Push packets as they arrive and pull audio when your output needs samples. stray adjusts the playout delay as network timing changes and conceals gaps when packets are lost.

### Usage

Give `Stray` a decoder and a sample rate. This AudioWorklet receives 20 ms mono PCM packets at 48 kHz. Each message carries a `Float32Array` in `pcm` and the sender timestamp of its first sample in microseconds. Use a 48 kHz AudioContext for playback.

```ts
import { type Decoder, Stray } from "@meowdia/stray";

const decoder: Decoder<Float32Array> = { decode: (pcm) => [pcm] };

class Playout extends AudioWorkletProcessor {
	player = new Stray({ decoder, sampleRate: 48000 });

	constructor() {
		super();
		this.port.onmessage = ({ data }) => this.player.push(data.pcm, data.timestamp);
	}

	process(_inputs: Float32Array[][], [output]: Float32Array[][]) {
		if (output) {
			this.player.pull(output);
		}
		return true;
	}
}

registerProcessor("playout", Playout);
```

### API

Import `Stray` from `@meowdia/stray`. The package also exports the TypeScript types `StrayOptions`, `Decoder`, `PushOptions`, `Operation`, and `Statistics`.

#### `new Stray(options)`

| Option                         | Default       | Meaning                                                                                                                    |
| ------------------------------ | ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `decoder`                      | Required      | A synchronous `Decoder<P>` for your packet payload type. `P` defaults to `Uint8Array`.                                     |
| `sampleRate`                   | Required      | Decoder and output sample rate in Hz. Use 8000, 16000, 32000, 44100, or 48000.                                             |
| `channels`                     | `1`           | Number of decoded audio channels, from 1 to 16.                                                                            |
| `minimumDelay`, `maximumDelay` | `0` each      | Target delay limits in milliseconds, each from 0 to 10,000. A maximum of zero disables the cap.                            |
| `timeStretching`               | `true`        | Adjust playback speed to reach the target delay.                                                                           |
| `fastAccelerate`               | `false`       | Allow faster catch-up when the buffer is far above its target.                                                             |
| `maxPackets`                   | `200`         | Packet buffer capacity.                                                                                                    |
| `clock`                        | Playout clock | Optional `() => number` returning packet arrival time in milliseconds. The default clock advances 10 ms per playout block. |

#### Player methods

**`push(payload, timestamp, options?): void`** queues a packet. Pass the sender time of its first sample in **microseconds**. Any timestamp origin works. The player decodes on demand during `pull`, so keep the queued payload available. All `PushOptions` fields are optional.

| Option       | Default                              | Meaning                                                                                               |
| ------------ | ------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `duration`   | Previous duration, initially `20000` | Packet duration in microseconds. It must round to at least one sample and can be at most 120 ms.      |
| `redundancy` | `0`                                  | Number of preceding frames recoverable from this payload. Each has the current packet's duration.     |
| `dtx`        | `false`                              | Marks a packet sent during discontinuous transmission. Its decoded audio is treated as comfort noise. |

For 1024-sample packets at 44.1 kHz, pass `{ duration: 1024 * 1_000_000 / 44100 }` on the first push. When packet sizes vary, use each packet's first sample for its timestamp and pass its actual duration as `samplesPerChannel * 1_000_000 / sampleRate`. This keeps packet boundaries precise when packets arrive out of order.

**`pull(output: readonly Float32Array[]): boolean`** fills the caller's equal-length channel arrays. You can request any number of samples per call. Mono audio is copied to every output channel. Before the first packet, it writes silence and returns `false`. After a packet arrives, it returns `true`, including when it fills a gap with concealed audio.

**`reset(): void`** clears buffered packets and audio and calls the decoder's optional `reset()` hook. The next packet starts a new timestamp timeline. Statistics accumulate across resets.

#### Player properties

| Property                       | Meaning                                                                                                                                                                            |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `minimumDelay`, `maximumDelay` | Read or change the configured target delay limits during playback, in milliseconds.                                                                                                |
| `targetDelay`                  | Current target playout delay in milliseconds.                                                                                                                                      |
| `delay`                        | Smoothed amount of buffered audio in milliseconds, including decoded samples waiting for the next pull.                                                                            |
| `playoutTimestamp`             | Sender timestamp of the next output sample in microseconds. Undefined before decoding and during comfort noise.                                                                    |
| `operation`                    | Operation for the last 10 ms block, or `undefined` before playout. Values are `normal`, `merge`, `expand`, `accelerate`, `fastAccelerate`, `preemptiveExpand`, and `comfortNoise`. |
| `stats`                        | Snapshot of lifetime counters, including `concealedSamples`, `packetsDiscarded`, and `insertedSamplesForDeceleration`.                                                             |

#### `Decoder<P>`

Audio callbacks return one equal-length `Float32Array` per configured channel, with samples from -1 to 1, or `undefined` when audio is unavailable. Only `decode` is required.

| Method                   | When the player calls it                                                                                         |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `decode(payload)`        | To decode a queued packet. Return `undefined` to trigger loss concealment.                                       |
| `recover(payload, back)` | To recover a missing frame from this packet's redundancy. A `back` of 1 selects the immediately preceding frame. |
| `conceal(samples)`       | To cover a loss. Supply at least `samples` per channel, or return `undefined` to use built-in concealment.       |
| `comfortNoise(samples)`  | To fill gaps between DTX packets. Short blocks may be requested again. The fallback is silence.                  |
| `reset()`                | To clear decoder state. Returns `void`.                                                                          |

#### Customization

The `Stray` constructor also accepts the options below. Import their types and default implementations from `@meowdia/stray/parts`. [All parts exports](src/parts.ts)

| Option                           | Purpose                                                                                                                                                    |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `controller`                     | Factory that selects playout operations and sets the target delay. Defaults to `createDecisionLogic`.                                                      |
| `delayManager`                   | Override delay estimator settings with an object such as `{ quantile: 0.95 }`. Other fields use `DELAY_MANAGER_DEFAULTS`.                                  |
| `smartFlushing`                  | Enable partial flushes with `SMART_FLUSHING_DEFAULTS` or an object such as `{ targetLevelThresholdMs: 600, targetLevelMultiplier: 1.5 }`. Omit to disable. |
| `expand`                         | Factory for packet loss concealment. The default factory creates an `Expand` instance.                                                                     |
| `accelerate`, `preemptiveExpand` | Factories for speeding up and slowing down playback. The defaults create `Accelerate` and `PreemptiveExpand` instances.                                    |

### Community

You can reach us on [Discord](https://discord.meowdia.com/).

### Contributing

Run `devenv shell` to install dependencies and load the development tools. Run `just check` for linting, type checking, formatting, the build, tests and license checks. Use `just fmt` to format changes.

### License

`(MIT OR Apache-2.0) AND BSD-3-Clause`. See the [license texts](LICENSES/).
