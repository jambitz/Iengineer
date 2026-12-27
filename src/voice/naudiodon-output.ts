import {
  AudioIO,
  SampleFormat16Bit,
  type AudioOptions,
  type IoStreamWrite,
} from "naudiodon2";
import type { AudioClip } from "./audio-assets";
import type { AudioOutput } from "./audio-output";

export interface NaudiodonOutputOptions {
  sampleRateHz: number;
  deviceId?: number;
  chunkDurationMs?: number;
}

const DEFAULT_CHUNK_DURATION_MS = 10;

export class NaudiodonAudioOutput implements AudioOutput {
  private readonly stream: IoStreamWrite;
  private readonly sampleRateHz: number;
  private readonly chunkSamples: number;
  private streamError: Error | undefined;
  private playing = false;
  private closed = false;

  constructor(options: NaudiodonOutputOptions) {
    const chunkDurationMs = options.chunkDurationMs ?? DEFAULT_CHUNK_DURATION_MS;
    if (!Number.isInteger(options.sampleRateHz) || options.sampleRateHz <= 0) {
      throw new RangeError("sample rate must be a positive integer");
    }
    if (!Number.isFinite(chunkDurationMs) || chunkDurationMs <= 0) {
      throw new RangeError("chunk duration must be positive");
    }

    this.sampleRateHz = options.sampleRateHz;
    this.chunkSamples = Math.max(1, Math.floor((this.sampleRateHz * chunkDurationMs) / 1000));
    const outOptions: AudioOptions = {
      channelCount: 1,
      sampleFormat: SampleFormat16Bit,
      sampleRate: this.sampleRateHz,
      maxQueue: 1,
      framesPerBuffer: 0,
      highwaterMark: this.chunkSamples * 2,
      closeOnError: true,
    };
    if (options.deviceId !== undefined) {
      outOptions.deviceId = options.deviceId;
    }
    this.stream = AudioIO({ outOptions });
    this.stream.on("error", (error: Error) => {
      this.streamError = error;
    });
    this.stream.start();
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

    this.playing = true;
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
        await this.writePcm16(clip.samples.subarray(start, end));
      }
      signal.throwIfAborted();
      this.throwStreamError();
    } finally {
      this.playing = false;
    }
  }

  async close(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    await new Promise<void>((resolve) => this.stream.quit(resolve));
    this.throwStreamError();
  }

  private async writePcm16(samples: Float32Array): Promise<void> {
    const pcm = Buffer.alloc(samples.length * 2);
    samples.forEach((sample, index) => {
      if (!Number.isFinite(sample)) {
        throw new RangeError("audio samples must be finite");
      }
      const clamped = Math.max(-1, Math.min(1, sample));
      const value = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
      pcm.writeInt16LE(value, index * 2);
    });
    await new Promise<void>((resolve, reject) => {
      this.stream.write(pcm, (error?: Error | null) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }

  private throwStreamError(): void {
    if (this.streamError !== undefined) {
      throw this.streamError;
    }
  }
}
