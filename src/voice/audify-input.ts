import { createRequire } from "node:module";
import type { RtAudio, RtAudioDeviceInfo } from "audify";

interface AudifyBinding {
  RtAudio: typeof import("audify").RtAudio;
  RtAudioFormat: { RTAUDIO_SINT16: number };
}

const audify = createRequire(import.meta.url)("audify") as AudifyBinding;

export type RtAudioInputPort = Pick<
  RtAudio,
  | "closeStream"
  | "getDefaultInputDevice"
  | "getDevices"
  | "isStreamOpen"
  | "isStreamRunning"
  | "openStream"
  | "start"
  | "stop"
>;

export interface StreamingPcm16Resampler {
  process(chunk: Buffer): Buffer;
}

export interface AudifyInputOptions {
  sampleRateHz: number;
  targetSampleRateHz?: number;
  deviceId?: number;
  chunkDurationMs?: number;
  onPcmChunk: (pcm16Mono: Buffer) => void;
}

export interface AudifyInputDependencies {
  audio?: RtAudioInputPort;
}

const DEFAULT_TARGET_SAMPLE_RATE_HZ = 16_000;
const DEFAULT_CHUNK_DURATION_MS = 20;

export function resolveAudioInputDeviceId(
  rawValue: string | undefined,
  devices: readonly Pick<RtAudioDeviceInfo, "id" | "inputChannels">[],
): number | undefined {
  if (rawValue === undefined || rawValue.trim().length === 0) {
    return undefined;
  }
  const deviceId = Number(rawValue);
  if (!Number.isSafeInteger(deviceId) || deviceId < -1) {
    throw new RangeError("IENGINEER_AUDIO_INPUT_DEVICE_ID must be -1 or a valid device id");
  }
  if (deviceId === -1) {
    return -1;
  }
  const match = devices.find((device) => device.id === deviceId && device.inputChannels > 0);
  if (match === undefined) {
    throw new Error(`Audio input device ${deviceId} is not available`);
  }
  return deviceId;
}

export function getAudioInputSampleRate(
  device: Pick<RtAudioDeviceInfo, "preferredSampleRate">,
): number {
  const rate = device.preferredSampleRate;
  if (!Number.isInteger(rate) || rate <= 0) {
    throw new RangeError("input device preferred sample rate must be a positive integer");
  }
  return rate;
}

export function createStreamingPcm16Resampler(
  inputSampleRateHz: number,
  outputSampleRateHz = DEFAULT_TARGET_SAMPLE_RATE_HZ,
): StreamingPcm16Resampler {
  if (!Number.isInteger(inputSampleRateHz) || inputSampleRateHz <= 0) {
    throw new RangeError("input sample rate must be a positive integer");
  }
  if (!Number.isInteger(outputSampleRateHz) || outputSampleRateHz <= 0) {
    throw new RangeError("output sample rate must be a positive integer");
  }
  if (inputSampleRateHz === outputSampleRateHz) {
    return { process: (chunk) => chunk };
  }

  const step = inputSampleRateHz / outputSampleRateHz;
  let phase = 0;
  let previousSample = 0;
  let hasPrevious = false;

  return {
    process(chunk: Buffer): Buffer {
      const inputFrames = Math.floor(chunk.length / 2);
      if (inputFrames === 0) {
        return Buffer.alloc(0);
      }
      const outValues: number[] = [];
      let position = phase;
      while (position < inputFrames) {
        const base = Math.floor(position);
        const frac = position - base;
        const first =
          base < 0
            ? (hasPrevious ? previousSample : chunk.readInt16LE(0))
            : chunk.readInt16LE(base * 2);
        const second =
          base + 1 < inputFrames ? chunk.readInt16LE((base + 1) * 2) : first;
        const interpolated = Math.round(first + (second - first) * frac);
        outValues.push(Math.max(-32768, Math.min(32767, interpolated)));
        position += step;
      }
      phase = position - inputFrames;
      previousSample = chunk.readInt16LE((inputFrames - 1) * 2);
      hasPrevious = true;

      const output = Buffer.alloc(outValues.length * 2);
      for (let i = 0; i < outValues.length; i += 1) {
        output.writeInt16LE(outValues[i]!, i * 2);
      }
      return output;
    },
  };
}

export function createRtAudioInput(): RtAudioInputPort {
  return new audify.RtAudio();
}

export class AudifyAudioInput {
  private readonly audio: RtAudioInputPort;
  private readonly resampler: StreamingPcm16Resampler;
  private closed = false;

  constructor(
    options: AudifyInputOptions,
    dependencies: AudifyInputDependencies = {},
  ) {
    const targetSampleRateHz = options.targetSampleRateHz ?? DEFAULT_TARGET_SAMPLE_RATE_HZ;
    const chunkDurationMs = options.chunkDurationMs ?? DEFAULT_CHUNK_DURATION_MS;
    if (!Number.isInteger(options.sampleRateHz) || options.sampleRateHz <= 0) {
      throw new RangeError("sample rate must be a positive integer");
    }
    this.audio = dependencies.audio ?? new audify.RtAudio();
    this.resampler = createStreamingPcm16Resampler(options.sampleRateHz, targetSampleRateHz);

    const requestedFrames = Math.max(
      1,
      Math.floor((options.sampleRateHz * chunkDurationMs) / 1000),
    );
    const deviceId =
      options.deviceId === undefined || options.deviceId === -1
        ? this.audio.getDefaultInputDevice()
        : options.deviceId;
    try {
      this.audio.openStream(
        null,
        { deviceId, nChannels: 1, firstChannel: 0 },
        audify.RtAudioFormat.RTAUDIO_SINT16 as Parameters<RtAudioInputPort["openStream"]>[2],
        options.sampleRateHz,
        requestedFrames,
        "Iengineer Mic",
        (inputData) => {
          if (this.closed) return;
          const resampled = this.resampler.process(inputData);
          if (resampled.length > 0) {
            options.onPcmChunk(resampled);
          }
        },
        null,
        0 as NonNullable<Parameters<RtAudioInputPort["openStream"]>[8]>,
      );
      this.audio.start();
    } catch (error) {
      if (this.audio.isStreamOpen()) {
        this.audio.closeStream();
      }
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.audio.isStreamOpen()) {
      try {
        if (this.audio.isStreamRunning()) {
          this.audio.stop();
        }
      } finally {
        this.audio.closeStream();
      }
    }
  }
}
