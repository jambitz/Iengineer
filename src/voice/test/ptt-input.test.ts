import { describe, expect, it, vi } from "vitest";
import { createStreamingPcm16Resampler } from "../audify-input";
import { PttController } from "../ptt-input";

function makePcm16(sampleCount: number, amplitude: number): Buffer {
  const buffer = Buffer.alloc(sampleCount * 2);
  const value = Math.round(amplitude * 32767);
  for (let i = 0; i < sampleCount; i += 1) {
    buffer.writeInt16LE(value, i * 2);
  }
  return buffer;
}

describe("PttController", () => {
  it("ignores presses shorter than 250 ms and sends nothing", () => {
    let nowMs = 1000;
    const onActivityStart = vi.fn();
    const onAudioChunk = vi.fn();
    const onActivityEnd = vi.fn();
    const onShortPress = vi.fn();
    const controller = new PttController({
      minHoldMs: 250,
      silenceRmsThreshold: 0.01,
      now: () => nowMs,
      onActivityStart,
      onAudioChunk,
      onActivityEnd,
      onShortPress,
    });

    controller.press();
    nowMs = 1100;
    controller.pushAudio(makePcm16(1600, 0.25));
    nowMs = 1200;
    controller.release();

    expect(onActivityStart).not.toHaveBeenCalled();
    expect(onAudioChunk).not.toHaveBeenCalled();
    expect(onActivityEnd).not.toHaveBeenCalled();
    expect(onShortPress).toHaveBeenCalledTimes(1);
  });

  it("buffers the first 250 ms and flushes after activityStart without clipping", () => {
    let nowMs = 0;
    const events: string[] = [];
    const sentChunks: Buffer[] = [];
    const controller = new PttController({
      minHoldMs: 250,
      silenceRmsThreshold: 0.01,
      now: () => nowMs,
      onActivityStart: () => {
        events.push("start");
      },
      onAudioChunk: (chunk) => {
        events.push(`chunk:${chunk.length / 2}`);
        sentChunks.push(chunk);
      },
      onActivityEnd: () => {
        events.push("end");
      },
    });

    controller.press();
    nowMs = 100;
    controller.pushAudio(makePcm16(1600, 0.3));
    expect(events).toEqual([]);

    nowMs = 200;
    controller.pushAudio(makePcm16(1600, 0.3));
    expect(events).toEqual([]);

    nowMs = 260;
    controller.pushAudio(makePcm16(960, 0.3));
    expect(events).toEqual(["start", "chunk:1600", "chunk:1600", "chunk:960"]);

    nowMs = 400;
    controller.release();
    expect(events).toEqual(["start", "chunk:1600", "chunk:1600", "chunk:960", "end"]);
    expect(sentChunks).toHaveLength(3);
  });

  it("reports silent capture and skips sending to Live", () => {
    let nowMs = 0;
    const onActivityStart = vi.fn();
    const onAudioChunk = vi.fn();
    const onActivityEnd = vi.fn();
    const onSilentCapture = vi.fn();
    const controller = new PttController({
      minHoldMs: 250,
      silenceRmsThreshold: 0.01,
      now: () => nowMs,
      onActivityStart,
      onAudioChunk,
      onActivityEnd,
      onSilentCapture,
    });

    controller.press();
    nowMs = 150;
    controller.pushAudio(makePcm16(2400, 0.0005));
    nowMs = 300;
    controller.pushAudio(makePcm16(2400, 0.0005));
    nowMs = 350;
    controller.release();

    expect(onActivityStart).not.toHaveBeenCalled();
    expect(onAudioChunk).not.toHaveBeenCalled();
    expect(onActivityEnd).not.toHaveBeenCalled();
    expect(onSilentCapture).toHaveBeenCalledTimes(1);
  });

  it("interrupts an active response when pressed again", () => {
    let nowMs = 0;
    const onInterrupt = vi.fn();
    const controller = new PttController({
      now: () => nowMs,
      onInterrupt,
      onActivityStart: () => {},
      onAudioChunk: () => {},
      onActivityEnd: () => {},
    });

    controller.press();
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    nowMs = 300;
    controller.release();
  });
});

describe("createStreamingPcm16Resampler", () => {
  it("resamples 48 kHz mono PCM16 to 16 kHz continuously across chunks", () => {
    const resampler = createStreamingPcm16Resampler(48000, 16000);
    const input = Buffer.alloc(4800 * 2);
    for (let i = 0; i < 4800; i += 1) {
      const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 16000);
      input.writeInt16LE(sample, i * 2);
    }

    const out1 = resampler.process(input.subarray(0, 1000 * 2));
    const out2 = resampler.process(input.subarray(1000 * 2, 2500 * 2));
    const out3 = resampler.process(input.subarray(2500 * 2));
    const combined = Buffer.concat([out1, out2, out3]);

    // 4800 frames at 48 kHz -> 1600 frames at 16 kHz (3200 bytes).
    expect(combined.length).toBe(1600 * 2);
    expect(combined.readInt16LE(0)).toBe(0);
  });

  it("passes through when sample rates already match", () => {
    const resampler = createStreamingPcm16Resampler(16000, 16000);
    const input = makePcm16(320, 0.2);
    expect(resampler.process(input)).toEqual(input);
  });
});
