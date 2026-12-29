import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import type { RtAudio } from "audify";
import type { AudioClip } from "./audio-assets";
import type { AudioOutput } from "./audio-output";

interface AudifyBinding {
  RtAudio: typeof import("audify").RtAudio;
  RtAudioFormat: { RTAUDIO_SINT16: number };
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
  channelCount?: 1 | 2;
  deviceId?: number;
  chunkDurationMs?: number;
}

export interface AudifyOutputDependencies {
  audio?: RtAudioPort;
  wait?: (durationMs: number, signal: AbortSignal) => Promise<void>;
}

const DEFAULT_CHUNK_DURATION_MS = 10;
const waitForPlayback = async (durationMs: number, signal: AbortSignal): Promise<void> => {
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
  private readonly channelCount: 1 | 2;
  private readonly chunkSamples: number;
  private readonly bytesPerWrite: number;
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
    const channelCount = options.channelCount ?? 1;
    if (channelCount !== 1 && channelCount !== 2) {
      throw new RangeError("channel count must be one or two");
    }

    this.audio = dependencies.audio ?? createRtAudio();
    this.wait = dependencies.wait ?? waitForPlayback;
    this.sampleRateHz = options.sampleRateHz;
    this.channelCount = channelCount;
    const requestedChunkSamples = Math.max(
      1,
      Math.floor((this.sampleRateHz * chunkDurationMs) / 1000),
    );

    const deviceId =
      options.deviceId === undefined || options.deviceId === -1
        ? this.audio.getDefaultOutputDevice()
        : options.deviceId;
    let actualChunkSamples: number;
    try {
      actualChunkSamples = this.audio.openStream(
        { deviceId, nChannels: this.channelCount, firstChannel: 0 },
        null,
        audify.RtAudioFormat.RTAUDIO_SINT16 as Parameters<RtAudioPort["openStream"]>[2],
        this.sampleRateHz,
        requestedChunkSamples,
        "Iengineer Radio",
        null,
        null,
        0 as NonNullable<Parameters<RtAudioPort["openStream"]>[8]>,
      );
      if (!Number.isInteger(actualChunkSamples) || actualChunkSamples <= 0) {
        throw new Error(`Audify returned an invalid frame size: ${actualChunkSamples}`);
      }
      this.audio.start();
    } catch (error) {
      if (this.audio.isStreamOpen()) {
        this.audio.closeStream();
      }
      throw error;
    }
    this.chunkSamples = actualChunkSamples;
    this.bytesPerWrite = this.chunkSamples * this.channelCount * 2;
    console.error(
      `[audio] stream sampleRateHz=${this.sampleRateHz} channels=${this.channelCount} ` +
        `frameSizeRequested=${requestedChunkSamples} frameSize=${this.chunkSamples} ` +
        `bytesPerWrite=${this.bytesPerWrite} underruns=unavailable`,
    );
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
    if ((clip.channelCount ?? 1) !== this.channelCount) {
      throw new RangeError("audio clip channel count does not match the output");
    }
    if (clip.samples.length % this.channelCount !== 0) {
      throw new RangeError("audio clip samples must contain complete output frames");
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
      const sampleFrameCount = clip.samples.length / this.channelCount;
      const totalClipBytes = clip.samples.length * 2;
      const writeCount = Math.ceil(sampleFrameCount / this.chunkSamples);
      console.error(
        `[audio] clip sampleRateHz=${this.sampleRateHz} channels=${this.channelCount} ` +
          `frameSize=${this.chunkSamples} bytesPerWrite=${this.bytesPerWrite} ` +
          `totalClipBytes=${totalClipBytes} writes=${writeCount} underruns=unavailable`,
      );
      for (let startFrame = 0; startFrame < sampleFrameCount; startFrame += this.chunkSamples) {
        signal.throwIfAborted();
        this.throwStreamError();
        this.throwIfStreamStopped();
        if (firstWrite) {
          onWriteStart?.();
          firstWrite = false;
        }
        const start = startFrame * this.channelCount;
        const end = Math.min(
          (startFrame + this.chunkSamples) * this.channelCount,
          clip.samples.length,
        );
        this.audio.write(this.encodePcm16(clip.samples.subarray(start, end)));
      }
      signal.throwIfAborted();
      this.throwStreamError();
      this.throwIfStreamStopped();
      if (sampleFrameCount > 0) {
        await this.wait((sampleFrameCount / this.sampleRateHz) * 1000, signal);
      }
      signal.throwIfAborted();
      this.throwStreamError();
      this.throwIfStreamStopped();
    } catch (error) {
      this.throwStreamError();
      throw error;
    } finally {
      signal.removeEventListener("abort", clearQueuedAudio);
      this.playing = false;
    }
  }

  async playStream(
    chunks: AsyncIterable<AudioClip>,
    signal: AbortSignal,
    onWriteStart?: () => void,
  ): Promise<void> {
    if (this.closed) {
      throw new Error("audio output is closed");
    }
    if (this.playing) {
      throw new Error("audio output does not support concurrent playback");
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
      const frameSamples = this.chunkSamples * this.channelCount;
      let pending = new Float32Array(0);
      let firstWrite = true;
      // Chunks arrive over time, so track when the queued audio will run out.
      let playbackEndsAtMs = 0;

      const writeFrame = (samples: Float32Array): void => {
        signal.throwIfAborted();
        this.throwStreamError();
        this.throwIfStreamStopped();
        if (firstWrite) {
          onWriteStart?.();
          firstWrite = false;
        }
        this.audio.write(this.encodePcm16(samples));
        playbackEndsAtMs =
          Math.max(playbackEndsAtMs, performance.now()) +
          (this.chunkSamples / this.sampleRateHz) * 1000;
      };

      for await (const clip of chunks) {
        signal.throwIfAborted();
        if (clip.sampleRateHz !== this.sampleRateHz) {
          throw new RangeError("audio clip sample rate does not match the output");
        }
        if ((clip.channelCount ?? 1) !== this.channelCount) {
          throw new RangeError("audio clip channel count does not match the output");
        }
        if (clip.samples.length % this.channelCount !== 0) {
          throw new RangeError("audio clip samples must contain complete output frames");
        }
        if (clip.samples.length === 0) {
          continue;
        }

        const merged = new Float32Array(pending.length + clip.samples.length);
        merged.set(pending, 0);
        merged.set(clip.samples, pending.length);

        let offset = 0;
        while (offset + frameSamples <= merged.length) {
          writeFrame(merged.subarray(offset, offset + frameSamples));
          offset += frameSamples;
        }
        pending = merged.subarray(offset).slice();
      }

      if (pending.length > 0) {
        writeFrame(pending);
      }

      signal.throwIfAborted();
      this.throwStreamError();
      this.throwIfStreamStopped();
      const remainingMs = playbackEndsAtMs - performance.now();
      if (remainingMs > 0) {
        await this.wait(remainingMs, signal);
      }
      signal.throwIfAborted();
      this.throwStreamError();
      this.throwIfStreamStopped();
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
    const pcm = Buffer.alloc(this.bytesPerWrite);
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

  private throwIfStreamStopped(): void {
    if (!this.audio.isStreamRunning()) {
      throw new Error("Audify audio stream stopped unexpectedly");
    }
  }
}
