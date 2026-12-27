import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import type { RtAudio } from "audify";
import type { AudioClip } from "./audio-assets";
import type { AudioOutput } from "./audio-output";

interface AudifyBinding {
  RtAudio: typeof import("audify").RtAudio;
  RtAudioFormat: { RTAUDIO_SINT16: number };
  RtAudioStreamFlags: { RTAUDIO_MINIMIZE_LATENCY: number };
}

const audify = createRequire(import.meta.url)("audify") as AudifyBinding;

export type RtAudioPort = Pick<
  RtAudio,
  | "clearOutputQueue"
  | "closeStream"
  | "getDefaultOutputDevice"
  | "getDevices"
  | "isStreamOpen"
  | "isStreamRunning"
  | "openStream"
  | "start"
  | "stop"
  | "write"
>;

export interface AudifyOutputOptions {
  sampleRateHz: number;
  deviceId?: number;
  chunkDurationMs?: number;
}

export interface AudifyOutputDependencies {
  audio?: RtAudioPort;
  wait?: (durationMs: number, signal: AbortSignal) => Promise<void>;
}

const DEFAULT_CHUNK_DURATION_MS = 10;
const waitForFrame = async (durationMs: number, signal: AbortSignal): Promise<void> => {
  try {
    await delay(durationMs, undefined, { signal });
  } catch (error) {
    if (signal.aborted) {
      throw signal.reason;
    }
    throw error;
  }
};

export function createRtAudio(): RtAudioPort {
  return new audify.RtAudio();
}

export class AudifyAudioOutput implements AudioOutput {
  private readonly audio: RtAudioPort;
  private readonly sampleRateHz: number;
  private readonly chunkSamples: number;
  private readonly frameDurationMs: number;
  private readonly wait: (durationMs: number, signal: AbortSignal) => Promise<void>;
  private streamError: Error | undefined;
  private playing = false;
  private closed = false;

  constructor(
    options: AudifyOutputOptions,
    dependencies: AudifyOutputDependencies = {},
  ) {
    const chunkDurationMs = options.chunkDurationMs ?? DEFAULT_CHUNK_DURATION_MS;
    if (!Number.isInteger(options.sampleRateHz) || options.sampleRateHz <= 0) {
      throw new RangeError("sample rate must be a positive integer");
    }
    if (!Number.isFinite(chunkDurationMs) || chunkDurationMs <= 0) {
      throw new RangeError("chunk duration must be positive");
    }

    this.audio = dependencies.audio ?? createRtAudio();
    this.wait = dependencies.wait ?? waitForFrame;
    this.sampleRateHz = options.sampleRateHz;
    this.chunkSamples = Math.max(
      1,
      Math.floor((this.sampleRateHz * chunkDurationMs) / 1000),
    );
    this.frameDurationMs = (this.chunkSamples / this.sampleRateHz) * 1000;

    const deviceId =
      options.deviceId === undefined || options.deviceId === -1
        ? this.audio.getDefaultOutputDevice()
        : options.deviceId;
    try {
      this.audio.openStream(
        { deviceId, nChannels: 1, firstChannel: 0 },
        null,
        audify.RtAudioFormat.RTAUDIO_SINT16 as Parameters<RtAudioPort["openStream"]>[2],
        this.sampleRateHz,
        this.chunkSamples,
        "Iengineer Radio",
        null,
        null,
        audify.RtAudioStreamFlags.RTAUDIO_MINIMIZE_LATENCY as NonNullable<
          Parameters<RtAudioPort["openStream"]>[8]
        >,
        (type, message) => {
          this.streamError = new Error(`Audify audio error (${type}): ${message}`);
        },
      );
      this.audio.start();
    } catch (error) {
      if (this.audio.isStreamOpen()) {
        this.audio.closeStream();
      }
      throw error;
    }
  }

  async play(
    clip: AudioClip,
    signal: AbortSignal,
    onWriteStart?: () => void,
  ): Promise<void> {
    if (this.closed) {
      throw new Error("audio output is closed");
    }
    if (this.playing) {
      throw new Error("audio output does not support concurrent playback");
    }
    if (clip.sampleRateHz !== this.sampleRateHz) {
      throw new RangeError("audio clip sample rate does not match the output");
    }

    signal.throwIfAborted();
    this.playing = true;
    const clearQueuedAudio = () => {
      try {
        this.audio.clearOutputQueue();
      } catch (error) {
        this.streamError =
          error instanceof Error ? error : new Error(String(error));
      }
    };
    signal.addEventListener("abort", clearQueuedAudio, { once: true });
    try {
      let firstWrite = true;
      for (let start = 0; start < clip.samples.length; start += this.chunkSamples) {
        signal.throwIfAborted();
        this.throwStreamError();
        if (firstWrite) {
          onWriteStart?.();
          firstWrite = false;
        }
        const end = Math.min(start + this.chunkSamples, clip.samples.length);
        this.audio.write(this.encodePcm16(clip.samples.subarray(start, end)));
        await this.wait(this.frameDurationMs, signal);
      }
      signal.throwIfAborted();
      this.throwStreamError();
    } catch (error) {
      this.throwStreamError();
      throw error;
    } finally {
      signal.removeEventListener("abort", clearQueuedAudio);
      this.playing = false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.audio.isStreamOpen()) {
      try {
        this.audio.clearOutputQueue();
        if (this.audio.isStreamRunning()) {
          this.audio.stop();
        }
      } finally {
        this.audio.closeStream();
      }
    }
    this.throwStreamError();
  }

  private encodePcm16(samples: Float32Array): Buffer {
    const pcm = Buffer.alloc(this.chunkSamples * 2);
    samples.forEach((sample, index) => {
      if (!Number.isFinite(sample)) {
        throw new RangeError("audio samples must be finite");
      }
      const clamped = Math.max(-1, Math.min(1, sample));
      const value = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      pcm.writeInt16LE(value, index * 2);
    });
    return pcm;
  }

  private throwStreamError(): void {
    if (this.streamError !== undefined) {
      throw this.streamError;
    }
  }
}
