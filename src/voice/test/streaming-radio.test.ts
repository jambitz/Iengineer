import { describe, expect, it, vi } from "vitest";
import { AudifyAudioOutput, type RtAudioPort } from "../audify-output";
import { applyRadioFilter, createStreamingRadioFilter } from "../radio-filter";
import { createStreamingRadioProcessor } from "../streaming-radio";

function createFakeAudio(frameSizeOverride?: number) {
  const state = {
    writes: [] as Buffer[],
    pendingWrites: [] as Buffer[],
    openCount: 0,
    startCount: 0,
    stopCount: 0,
    closeCount: 0,
    clearCount: 0,
    firstWriteStarted: undefined as (() => void) | undefined,
  };
  const audio: RtAudioPort = {
    openStream: (...args) => {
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

describe("createStreamingRadioFilter", () => {
  it("matches whole-buffer applyRadioFilter across arbitrary chunk boundaries", () => {
    const sampleRateHz = 24000;
    const input = new Float32Array(2000);
    for (let i = 0; i < input.length; i += 1) {
      input[i] = 0.5 * Math.sin((2 * Math.PI * 700 * i) / sampleRateHz) +
        0.2 * Math.sin((2 * Math.PI * 1900 * i) / sampleRateHz);
    }

    for (const preset of ["light", "medium", "heavy"] as const) {
      const expected = applyRadioFilter(input, sampleRateHz, preset, 0.85);
      const filter = createStreamingRadioFilter(sampleRateHz, preset, 0.85);
      const out1 = filter.process(input.subarray(0, 317));
      const out2 = filter.process(input.subarray(317, 1024));
      const out3 = filter.process(input.subarray(1024));
      const reassembled = new Float32Array(input.length);
      reassembled.set(out1, 0);
      reassembled.set(out2, out1.length);
      reassembled.set(out3, out1.length + out2.length);
      expect(reassembled.length).toBe(expected.length);
      for (let i = 0; i < expected.length; i += 1) {
        expect(reassembled[i]).toBeCloseTo(expected[i]!, 6);
      }
    }
  });
});

describe("createStreamingRadioProcessor", () => {
  it("emits filtered resampled stereo chunks with opening/closing beeps and static bed in heavy mode", () => {
    const processor = createStreamingRadioProcessor({
      inputSampleRateHz: 24000,
      outputFormat: { sampleRateHz: 48000, channelCount: 2 },
      filterPreset: "heavy",
      beepPreset: "single",
      intensity: 1,
    });
    const openClip = processor.getOpeningClip();
    expect(openClip.sampleRateHz).toBe(48000);
    expect(openClip.channelCount).toBe(2);
    expect(openClip.samples.length).toBeGreaterThan(0);
    expect(openClip.samples[0]).toBe(0);

    const speechA = processor.processChunk({
      sampleRateHz: 24000,
      samples: new Float32Array(240).fill(0.25),
    });
    const speechB = processor.processChunk({
      sampleRateHz: 24000,
      samples: new Float32Array(240).fill(0.25),
    });
    expect(speechA.sampleRateHz).toBe(48000);
    expect(speechA.channelCount).toBe(2);
    // 240 mono frames at 24 kHz -> ~480 stereo frames (960 samples) at 48 kHz.
    expect(speechA.samples.length + speechB.samples.length).toBeGreaterThanOrEqual(1900);
    expect(speechA.samples[0]).toBe(0);
    expect(speechB.samples.some((sample) => sample !== 0)).toBe(true);

    const closeClip = processor.getClosingClip();
    expect(closeClip.sampleRateHz).toBe(48000);
    expect(closeClip.channelCount).toBe(2);
    expect(closeClip.samples.length).toBeGreaterThan(0);
    expect(closeClip.samples.at(-1)).toBe(0);
  });

  it("omits beep clips when beepPreset is none", () => {
    const processor = createStreamingRadioProcessor({
      inputSampleRateHz: 24000,
      outputFormat: { sampleRateHz: 24000, channelCount: 1 },
      filterPreset: "medium",
      beepPreset: "none",
      intensity: 1,
    });
    expect(processor.getOpeningClip().samples).toHaveLength(0);
    expect(processor.getClosingClip().samples).toHaveLength(0);
  });
});

describe("AudifyAudioOutput.playStream", () => {
  it("streams chunks as they arrive over one persistent stream and pads only the tail", async () => {
    const { audio, state } = createFakeAudio(4);
    const wait = vi.fn(async () => {});
    const onWriteStart = vi.fn();
    const output = new AudifyAudioOutput(
      { sampleRateHz: 1000, chunkDurationMs: 4 },
      { audio, wait },
    );
    const writesAtSecondChunk: number[] = [];

    async function* chunks() {
      yield { sampleRateHz: 1000, samples: Float32Array.from([0.25, 0.5, 0.25, 0.5, 0.25]) };
      writesAtSecondChunk.push(state.writes.length);
      yield { sampleRateHz: 1000, samples: Float32Array.from([0.5, 0.25, 0.5, 0.25, 0.5]) };
    }

    await output.playStream(chunks(), new AbortController().signal, onWriteStart);

    // First full frame of 4 samples must be written before the second chunk is awaited.
    expect(writesAtSecondChunk).toEqual([1]);
    expect(onWriteStart).toHaveBeenCalledTimes(1);
    expect(state.writes).toHaveLength(3);
    expect(state.writes.map((w) => w.length)).toEqual([8, 8, 8]);
    expect(state.openCount).toBe(1);
    expect(state.startCount).toBe(1);

    await output.close();
    expect(state.stopCount).toBe(1);
    expect(state.closeCount).toBe(1);
  });

  it("clears queued audio immediately when aborted mid-stream", async () => {
    const { audio, state } = createFakeAudio(4);
    const controller = new AbortController();
    const output = new AudifyAudioOutput(
      { sampleRateHz: 1000, chunkDurationMs: 4 },
      { audio, wait: async () => {} },
    );

    async function* chunks() {
      yield { sampleRateHz: 1000, samples: Float32Array.from([0.5, 0.5, 0.5, 0.5]) };
      controller.abort(new Error("spotter-p1"));
      yield { sampleRateHz: 1000, samples: Float32Array.from([0.25, 0.25, 0.25, 0.25]) };
    }

    await expect(
      output.playStream(chunks(), controller.signal),
    ).rejects.toThrow("spotter-p1");
    expect(state.clearCount).toBe(1);
    expect(state.writes).toHaveLength(1);
    expect(state.openCount).toBe(1);
    expect(state.closeCount).toBe(0);

    await output.close();
  });
});
