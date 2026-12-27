import { describe, expect, it } from "vitest";
import { applyRadioFilter, createRadioClick } from "../radio-filter";

function tone(frequencyHz: number, sampleRateHz: number): Float32Array {
  return Float32Array.from({ length: sampleRateHz }, (_, index) =>
    Math.sin((2 * Math.PI * frequencyHz * index) / sampleRateHz),
  );
}

function rms(samples: Float32Array): number {
  const energy = samples.reduce((sum, sample) => sum + sample * sample, 0);
  return Math.sqrt(energy / samples.length);
}

describe("radio filter", () => {
  it("attenuates frequencies outside the specified voice band", () => {
    const sampleRateHz = 24000;
    const lowTone = tone(100, sampleRateHz);
    const voiceTone = tone(1000, sampleRateHz);

    const filteredLow = applyRadioFilter(lowTone, sampleRateHz, 1);
    const filteredVoice = applyRadioFilter(voiceTone, sampleRateHz, 1);

    expect(rms(filteredLow)).toBeLessThan(rms(lowTone) * 0.2);
    expect(rms(filteredVoice)).toBeGreaterThan(rms(voiceTone) * 0.5);
  });

  it("supports a clean bypass and creates deterministic radio clicks", () => {
    const samples = tone(1000, 24000);

    expect(applyRadioFilter(samples, 24000, 0)).toEqual(samples);
    expect(createRadioClick(24000, 0.8)).toEqual(createRadioClick(24000, 0.8));
    expect(createRadioClick(24000, 0.8).samples.some((sample) => sample !== 0)).toBe(true);
  });
});
