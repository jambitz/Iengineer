import { describe, expect, it } from "vitest";
import type { AudioClip, AudioOutput } from "../audio-output";
import { type Call } from "../priority-queue";
import { RadioQueue, type VoiceTimingEvent } from "../radio-queue";

const clip: AudioClip = { sampleRateHz: 24000, samples: new Float32Array([0]) };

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
    const timingEvents: VoiceTimingEvent[] = [];
    const output: AudioOutput = {
      play: (_clip, signal, onWriteStart) => {
        playCount += 1;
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
      ["radio-open", clip],
      ["radio-close", clip],
      ["gap-update", clip],
      ["side", clip],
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
    expect(
      timingEvents.filter((event) => event.callId === "gap-update").map((event) => event.stage),
    ).toEqual(["created", "enqueued", "dequeued", "output-write-start"]);
  });
});
