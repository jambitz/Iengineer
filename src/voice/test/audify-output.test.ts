import { describe, expect, it, vi } from "vitest";
import { decodeWavMono16, encodeWavMono16 } from "../audio-assets";
import { getAudioOutputFormat } from "../audio-device-config";
import type { RtAudioPort } from "../audify-output";
import { AudifyAudioOutput } from "../audify-output";
import { RadioQueue } from "../radio-queue";

function createFakeAudio(frameSizeOverride?: number) {
  const state = {
    writes: [] as Buffer[],
    pendingWrites: [] as Buffer[],
    playedWrites: [] as Buffer[],
    openArgs: undefined as Parameters<RtAudioPort["openStream"]> | undefined,
    openCount: 0,
    startCount: 0,
    stopCount: 0,
    closeCount: 0,
    clearCount: 0,
    firstWriteStarted: undefined as (() => void) | undefined,
    drain: () => {
      state.playedWrites.push(...state.pendingWrites);
      state.pendingWrites = [];
    },
  };
  const audio: RtAudioPort = {
    openStream: (...args) => {
      state.openArgs = args;
      state.openCount += 1;
      return frameSizeOverride ?? args[4];
    },
    start: () => {
      state.startCount += 1;
    },
    stop: () => {
      state.stopCount += 1;
    },
    isStreamOpen: () => true,
    isStreamRunning: () => true,
    write: (pcm) => {
      const copy = Buffer.from(pcm);
      state.writes.push(copy);
      state.pendingWrites.push(copy);
      state.firstWriteStarted?.();
      state.firstWriteStarted = undefined;
    },
    clearOutputQueue: () => {
      state.clearCount += 1;
      state.pendingWrites = [];
    },
    closeStream: () => {
      state.closeCount += 1;
    },
    getDevices: () => [],
    getDefaultOutputDevice: () => 3,
  };
  return { audio, state };
}

describe("AudifyAudioOutput", () => {
  it("queues a complete clip without timer-paced writes and preserves padded samples", async () => {
    const { audio, state } = createFakeAudio(4);
    const samples = Float32Array.from([
      -1,
      -0.75,
      -0.5,
      -0.25,
      0,
      0.25,
      0.5,
      0.75,
      1,
      -0.125,
    ]);
    const wait = vi.fn(async () => {
      expect(state.writes).toHaveLength(3);
    });
    const output = new AudifyAudioOutput(
      { sampleRateHz: 1000, chunkDurationMs: 4 },
      { audio, wait },
    );

    await output.play(
      { sampleRateHz: 1000, samples },
      new AbortController().signal,
    );

    expect(wait).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledWith(10, expect.any(AbortSignal));
    expect(state.openArgs?.[4]).toBe(4);
    expect(state.writes.map((write) => write.length)).toEqual([8, 8, 8]);
    const reassembled = Buffer.concat(state.writes);
    expect(
      Array.from({ length: 12 }, (_, index) => reassembled.readInt16LE(index * 2)),
    ).toEqual([
      -32768,
      -24576,
      -16384,
      -8192,
      0,
      8192,
      16384,
      24575,
      32767,
      -4096,
      0,
      0,
    ]);

    await output.close();
  });

  it("writes framed raw int16 samples and reuses one open stream", async () => {
    const { audio, state } = createFakeAudio();
    const wav = encodeWavMono16({
      sampleRateHz: 1000,
      samples: Float32Array.from([-1, -0.5, 0, 0.5, -0.25, 0, 0, 0, 0, 0, 0.25, -0.25]),
    });
    const decodedClip = decodeWavMono16(wav);
    const output = new AudifyAudioOutput(
      { sampleRateHz: 1000, deviceId: 3, chunkDurationMs: 10 },
      { audio, wait: async () => {} },
    );

    await output.play(decodedClip, new AbortController().signal);
    await output.play(
      { sampleRateHz: 1000, samples: Float32Array.from([0.25, -0.25, 0]) },
      new AbortController().signal,
    );

    expect(state.openArgs?.slice(0, 5)).toEqual([
      { deviceId: 3, nChannels: 1, firstChannel: 0 },
      null,
      2,
      1000,
      10,
    ]);
    expect(state.writes[0]?.toString("ascii", 0, 4)).not.toBe("RIFF");
    expect(state.writes.map((write) => write.length)).toEqual([20, 20, 20]);
    expect(
      Array.from({ length: 10 }, (_, index) => state.writes[0]?.readInt16LE(index * 2)),
    ).toEqual([-32768, -16384, 0, 16384, -8192, 0, 0, 0, 0, 0]);
    expect(state.startCount).toBe(1);

    await output.close();
    expect(state.stopCount).toBe(1);
    expect(state.closeCount).toBe(1);
  });

  it("opens a stereo stream and writes interleaved stereo samples", async () => {
    const { audio, state } = createFakeAudio(15);
    const outputFormat = getAudioOutputFormat({
      preferredSampleRate: 48000,
      outputChannels: 2,
    });
    const output = new AudifyAudioOutput(
      { ...outputFormat, deviceId: 3, chunkDurationMs: 10 },
      { audio, wait: async () => {} },
    );

    await output.play(
      {
        sampleRateHz: 48000,
        channelCount: 2,
        samples: Float32Array.from([0.25, -0.25, 0.5, -0.5]),
      },
      new AbortController().signal,
    );

    expect(state.openArgs?.[0]).toEqual({
      deviceId: 3,
      nChannels: 2,
      firstChannel: 0,
    });
    expect(state.openArgs?.[3]).toBe(48000);
    expect(state.openArgs?.[4]).toBe(480);
    expect(state.openArgs?.[8]).toBe(0);
    expect(state.openArgs).toHaveLength(9);
    expect(state.writes[0]?.length).toBe(60);
    expect(
      Array.from({ length: 4 }, (_, index) => state.writes[0]?.readInt16LE(index * 2)),
    ).toEqual([8192, -8192, 16384, -16384]);

    await output.close();
  });

  it("clears queued audio and sends the interrupting call through the same stream", async () => {
    const { audio, state } = createFakeAudio();
    let waitCount = 0;
    const wait = vi.fn(async (_durationMs: number, signal: AbortSignal) => {
      if (waitCount++ === 0) {
        await new Promise<void>((_resolve, reject) => {
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      state.drain();
    });
    const output = new AudifyAudioOutput(
      { sampleRateHz: 1000, chunkDurationMs: 10 },
      { audio, wait },
    );
    const phrase = (sample: number) => ({
      sampleRateHz: 1000,
      samples: new Float32Array(30).fill(sample),
    });
    const clips = new Map([
      ["radio-open", phrase(0.1)],
      ["radio-close", phrase(0.2)],
      ["gap-update", phrase(0.3)],
      ["car-left", phrase(0.75)],
    ]);
    const queue = new RadioQueue(output, clips, { now: () => 1 });
    const firstWriteStarted = new Promise<void>((resolveStarted) => {
      state.firstWriteStarted = resolveStarted;
    });

    expect(
      queue.enqueue(
        {
          id: "gap-update",
          priority: 4,
          phraseIds: ["gap-update"],
          createdAt: 0,
          isStillValid: () => true,
        },
        null,
      ),
    ).toBe(true);
    const lowerPriorityPlayback = queue.playNext(null, 1);
    await firstWriteStarted;
    expect(
      queue.enqueue(
        {
          id: "car-left",
          priority: 1,
          phraseIds: ["car-left"],
          createdAt: 1,
          isStillValid: () => true,
        },
        null,
      ),
    ).toBe(true);
    await lowerPriorityPlayback;

    expect(state.clearCount).toBe(1);
    expect(await queue.playNext(null, 2)).toBe(true);
    const writtenSamples = Buffer.concat(state.playedWrites);
    const int16Samples = Array.from(
      { length: writtenSamples.length / 2 },
      (_, index) => writtenSamples.readInt16LE(index * 2),
    );
    expect(int16Samples).toContain(24575);
    expect(int16Samples).not.toContain(9830);
    expect(state.openCount).toBe(1);
    expect(state.startCount).toBe(1);

    await output.close();
    expect(state.stopCount).toBe(1);
    expect(state.closeCount).toBe(1);
  });
});
