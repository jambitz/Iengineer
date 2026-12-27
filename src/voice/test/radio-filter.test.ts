import { describe, expect, it } from "vitest";
import {
  applyRadioFilter,
  createRadioBeep,
  createRadioClick,
  createRadioStaticBed,
  resolveRadioBeepPreset,
} from "../radio-filter";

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
  it("defaults radio beeps to none and validates configured presets", () => {
    expect(resolveRadioBeepPreset(undefined)).toBe("none");
    expect(resolveRadioBeepPreset("double")).toBe("double");
    expect(() => resolveRadioBeepPreset("alarm")).toThrow(/IENGINEER_RADIO_BEEP/);
  });

  it("attenuates frequencies outside the specified voice band", () => {
    const sampleRateHz = 24000;
    const lowTone = tone(100, sampleRateHz);
    const voiceTone = tone(1000, sampleRateHz);

    const filteredLow = applyRadioFilter(lowTone, sampleRateHz, "medium");
    const filteredVoice = applyRadioFilter(voiceTone, sampleRateHz, "medium");

    expect(rms(filteredLow)).toBeLessThan(rms(lowTone) * 0.2);
    expect(rms(filteredVoice)).toBeGreaterThan(rms(voiceTone) * 0.5);
  });

  it("supports a clean bypass and creates deterministic radio clicks", () => {
    const samples = tone(1000, 24000);

    expect(applyRadioFilter(samples, 24000, "heavy", 0)).toEqual(samples);
    expect(createRadioClick(24000, 0.8)).toEqual(createRadioClick(24000, 0.8));
    expect(createRadioClick(24000, 0.8).samples.some((sample) => sample !== 0)).toBe(true);
  });

  it("makes the heavy preset steeper and more compressed than the light preset", () => {
    const loudVoiceTone = Float32Array.from(
      { length: 24000 },
      (_, index) => 0.9 * Math.sin((2 * Math.PI * 1000 * index) / 24000),
    );
    const lowTone = tone(100, 24000);
    const heavyVoice = applyRadioFilter(loudVoiceTone, 24000, "heavy");
    const lightVoice = applyRadioFilter(loudVoiceTone, 24000, "light");

    expect(rms(applyRadioFilter(lowTone, 24000, "heavy"))).toBeLessThan(
      rms(lowTone) * 0.05,
    );
    expect(rms(heavyVoice)).toBeLessThan(rms(lightVoice));
  });

  it("creates three distinct beeps and a deterministic static bed", () => {
    const none = createRadioBeep(24000, "none");
    const single = createRadioBeep(24000, "single");
    const double = createRadioBeep(24000, "double");
    const squelch = createRadioBeep(24000, "squelch");
    const staticBed = createRadioStaticBed(24000);

    expect(none.samples).toHaveLength(0);
    expect(single.samples.length).toBeLessThan(double.samples.length);
    expect(double.samples.filter((sample) => sample === 0).length).toBeGreaterThan(500);
    expect(squelch.samples).not.toEqual(single.samples);
    expect(staticBed).toEqual(createRadioStaticBed(24000));
    expect(staticBed.samples.some((sample) => sample !== 0)).toBe(true);
  });
});
