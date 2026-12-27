import { beforeEach, describe, expect, it, vi } from "vitest";

const fakeDevice = vi.hoisted(() => {
  const state = {
    writes: [] as Buffer[],
    startCount: 0,
    quitCount: 0,
    holdNextWrite: false,
    firstWriteStarted: undefined as (() => void) | undefined,
    releaseWrite: undefined as (() => void) | undefined,
  };
  const stream = {
    on: () => stream,
    start: () => {
      state.startCount += 1;
    },
    write: (chunk: Buffer, callback: (error?: Error | null) => void) => {
      state.writes.push(Buffer.from(chunk));
      if (state.holdNextWrite) {
        state.holdNextWrite = false;
        state.releaseWrite = () => callback();
        state.firstWriteStarted?.();
      } else {
        callback();
      }
      return true;
    },
    quit: (callback?: () => void) => {
      state.quitCount += 1;
      callback?.();
    },
  };

  return { state, stream };
});

vi.mock("naudiodon2", () => ({
  AudioIO: () => fakeDevice.stream,
  SampleFormat16Bit: 16,
}));

import { decodeWavMono16, encodeWavMono16 } from "../audio-assets";
import { NaudiodonAudioOutput } from "../naudiodon-output";
import { RadioQueue } from "../radio-queue";

describe("NaudiodonAudioOutput", () => {
  beforeEach(() => {
    fakeDevice.state.writes.length = 0;
    fakeDevice.state.startCount = 0;
    fakeDevice.state.quitCount = 0;
    fakeDevice.state.holdNextWrite = false;
    fakeDevice.state.firstWriteStarted = undefined;
    fakeDevice.state.releaseWrite = undefined;
  });

  it("writes raw int16 samples and reuses the open stream after interruption", async () => {
    const samples = new Float32Array(20);
    samples.set([-1, -0.5, 0, 0.5, -0.25]);
    const wav = encodeWavMono16({ sampleRateHz: 1000, samples });
    const decodedClip = decodeWavMono16(wav);
    const output = new NaudiodonAudioOutput({
      sampleRateHz: 1000,
      chunkDurationMs: 10,
    });

    fakeDevice.state.holdNextWrite = true;
    const firstWriteStarted = new Promise<void>((resolveStarted) => {
      fakeDevice.state.firstWriteStarted = resolveStarted;
    });
    const controller = new AbortController();
    const interruptedPlayback = output.play(decodedClip, controller.signal);
    await firstWriteStarted;
    controller.abort();
    fakeDevice.state.releaseWrite?.();
    await expect(interruptedPlayback).rejects.toBe(controller.signal.reason);

    const firstWrite = fakeDevice.state.writes[0];
    expect(firstWrite).toBeDefined();
    expect(firstWrite?.toString("ascii", 0, 4)).not.toBe("RIFF");
    expect(firstWrite?.length).toBe(20);
    expect(
      Array.from({ length: 10 }, (_, index) => firstWrite?.readInt16LE(index * 2)),
    ).toEqual([-32768, -16384, 0, 16384, -8192, 0, 0, 0, 0, 0]);

    await output.play(
      { sampleRateHz: 1000, samples: Float32Array.from([0.25, -0.25, 0]) },
      new AbortController().signal,
    );
    expect(fakeDevice.state.startCount).toBe(1);
    expect(fakeDevice.state.quitCount).toBe(0);
    expect(fakeDevice.state.writes).toHaveLength(2);
    await output.close();
    expect(fakeDevice.state.quitCount).toBe(1);
  });

  it("writes the priority-one phrase to the same fake device after interrupting priority four", async () => {
    const output = new NaudiodonAudioOutput({
      sampleRateHz: 1000,
      chunkDurationMs: 10,
    });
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
    fakeDevice.state.holdNextWrite = true;
    const firstWriteStarted = new Promise<void>((resolveStarted) => {
      fakeDevice.state.firstWriteStarted = resolveStarted;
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
    fakeDevice.state.releaseWrite?.();
    await lowerPriorityPlayback;

    expect(await queue.playNext(null, 2)).toBe(true);
    const writtenSamples = Buffer.concat(fakeDevice.state.writes);
    const int16Samples = Array.from(
      { length: writtenSamples.length / 2 },
      (_, index) => writtenSamples.readInt16LE(index * 2),
    );
    expect(int16Samples).toContain(24575);
    expect(fakeDevice.state.startCount).toBe(1);
    expect(fakeDevice.state.quitCount).toBe(0);
    await output.close();
    expect(fakeDevice.state.quitCount).toBe(1);
  });
});
