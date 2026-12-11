// SPDX-FileCopyrightText: 2026 Meowdia Community
// SPDX-FileCopyrightText: 2019 The WebRTC project authors
// SPDX-License-Identifier: (MIT OR Apache-2.0) AND BSD-3-Clause

// Ported from libwebrtc api/neteq/neteq_controller.h, api/neteq/neteq.h.

import type { Clock } from "./clock.ts";
import type { DelayManagerConfig } from "./delay-manager.ts";

export const OPERATIONS = [
	"normal",
	"merge",
	"expand",
	"accelerate",
	"fastAccelerate",
	"preemptiveExpand",
	"rfc3389Cng",
	"rfc3389CngNoPacket",
	"codecInternalCng",
	"dtmf",
	"undefined",
] as const;
export type NetEqOperation = (typeof OPERATIONS)[number];

export const MODES = [
	"normal",
	"expand",
	"merge",
	"accelerateSuccess",
	"accelerateLowEnergy",
	"accelerateFail",
	"preemptiveExpandSuccess",
	"preemptiveExpandLowEnergy",
	"preemptiveExpandFail",
	"rfc3389Cng",
	"codecInternalCng",
	"codecPlc",
	"dtmf",
	"error",
	"undefined",
] as const;
export type Mode = (typeof MODES)[number];

export interface NetEqControllerConfig {
	allowTimeStretching: boolean;
	enableRtxHandling: boolean;
	maxPacketsInBuffer: number;
	baseMinDelayMs: number;
	clock: Clock;
}

export interface PacketInfo {
	timestamp: number;
	isDtx: boolean;
	isCng: boolean;
}

export interface PacketBufferInfo {
	dtxOrCng: boolean;
	numSamples: number;
	spanSamples: number;
	spanSamplesWaitTime: number;
	numPackets: number;
}

export interface NetEqStatus {
	targetTimestamp: number;
	expandMutefactor: number;
	lastPacketSamples: number;
	nextPacket: PacketInfo | undefined;
	lastMode: Mode;
	playDtmf: boolean;
	generatedNoiseSamples: number;
	packetBufferInfo: PacketBufferInfo;
	syncBufferSamples: number;
}

export interface PacketArrivedInfo {
	packetLengthSamples: number;
	mainTimestamp: number;
	mainSequenceNumber: number;
	isCngOrDtmf: boolean;
	isDtx: boolean;
	bufferFlush: boolean;
}

export interface Decision {
	operation: NetEqOperation;
	resetDecoder: boolean;
}

export interface NetEqController {
	reset(): void;
	softReset(): void;
	getDecision(status: NetEqStatus): Decision;
	registerEmptyPacket(): void;
	setSampleRate(fsHz: number, outputSizeSamples: number): void;
	setMaximumDelay(delayMs: number): boolean;
	setMinimumDelay(delayMs: number): boolean;
	setBaseMinimumDelay(delayMs: number): boolean;
	getBaseMinimumDelay(): number;
	expandDecision(operation: NetEqOperation): void;
	addSampleMemory(value: number): void;
	readonly targetLevelMs: number;
	readonly unlimitedTargetLevelMs: number;
	packetArrived(fsHz: number, shouldUpdateStats: boolean, info: PacketArrivedInfo): number | undefined;
	notifyMutedState(): void;
	readonly peakFound: boolean;
	readonly filteredBufferLevel: number;
	sampleMemory: number;
	readonly noiseFastForward: number;
	packetLengthSamples: number;
	prevTimeScale: boolean;
}

export type NetEqControllerFactory = (
	config: NetEqControllerConfig,
	delayManager?: Partial<DelayManagerConfig>,
) => NetEqController;
