import { describe, expect, it } from "vitest";
import { RADIO_STATIC_CLIP_ID, type AudioClip } from "../audio-assets";
import type { AudioOutput } from "../audio-output";
import { type Call } from "../priority-queue";
import { RadioQueue, type VoiceTimingEvent } from "../radio-queue";

function clip(sample: number, sampleRateHz = 24000): AudioClip {
  return { sampleRateHz, samples: new Float32Array([sample]) };
}

function call(id: string, priority: Call["priority"], valid = true): Call<null> {
  return {
    id,
    priority,
    phraseIds: [id],
    createdAt: 0,
    isStillValid: () => valid,
  };
}

describe("RadioQueue", () => {
  it("interrupts a priority-four message when a priority-one call arrives", async () => {
    let activeSignal: AbortSignal | undefined;
    let playCount = 0;
    const playedClips: AudioClip[] = [];
    const timingEvents: VoiceTimingEvent[] = [];
    const output: AudioOutput = {
      play: (transmission, signal, onWriteStart) => {
        playCount += 1;
        playedClips.push(transmission);
        onWriteStart?.();
        if (playCount === 1) {
          activeSignal = signal;
          return new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    };
    const clips = new Map([
      ["radio-open", clip(0.1)],
      ["radio-close", clip(0.2)],
      ["gap-update", clip(0.3)],
      ["side", clip(0.4)],
    ]);
    const queue = new RadioQueue(output, clips, {
      now: () => 123,
      onTiming: (event) => timingEvents.push(event),
    });

    expect(queue.enqueue(call("gap-update", 4), null)).toBe(true);
    const routinePlayback = queue.playNext(null, 0);
    expect(activeSignal?.aborted).toBe(false);

    expect(queue.enqueue(call("stale-side", 1, false), null)).toBe(false);
    expect(activeSignal?.aborted).toBe(false);
    expect(queue.enqueue(call("side", 1), null)).toBe(true);
    expect(activeSignal?.aborted).toBe(true);
    await routinePlayback;

    expect(await queue.playNext(null, 1)).toBe(true);
    expect(playCount).toBe(2);
    expect(playedClips[0]?.samples[0]).toBeCloseTo(0.1);
    expect(playedClips[1]?.samples[0]).toBeCloseTo(0.4);
    expect(
      timingEvents.filter((event) => event.callId === "gap-update").map((event) => event.stage),
    ).toEqual(["created", "enqueued", "dequeued", "output-write-start"]);
  });

  it("mixes the static bed only after radio-open and stops before radio-close", async () => {
    let playedClip: AudioClip | undefined;
    const output: AudioOutput = {
      play: (transmission) => {
        playedClip = transmission;
        return Promise.resolve();
      },
      close: () => Promise.resolve(),
    };
    const clips = new Map([
      ["radio-open", clip(0.1, 1000)],
      ["radio-close", clip(0.3, 1000)],
      ["gap-update", clip(0.2, 1000)],
      [RADIO_STATIC_CLIP_ID, clip(0.5, 1000)],
    ]);
    const queue = new RadioQueue(output, clips);

    expect(queue.enqueue(call("gap-update", 4), null)).toBe(true);
    expect(await queue.playNext(null, 1)).toBe(true);

    expect(playedClip?.samples[0]).toBeCloseTo(0.1);
    expect(playedClip?.samples[1]).toBeGreaterThan(0);
    expect(playedClip?.samples.at(-1)).toBeCloseTo(0.3);
  });
});
