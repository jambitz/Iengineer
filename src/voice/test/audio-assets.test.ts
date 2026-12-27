import { describe, expect, it } from "vitest";
import {
  convertAudioClip,
  decodeWavMono16,
  encodeWavMono16,
  fadeAudioClip,
  joinAudioClips,
} from "../audio-assets";
import {
  phraseIdsForNumber,
  phraseIdsForNumberWithTenths,
} from "../phrases";

describe("voice audio assets", () => {
  it("round-trips mono PCM WAV samples and sample rate", () => {
    const input = { sampleRateHz: 24000, samples: new Float32Array([-1, -0.5, 0, 0.5, 1]) };

    const output = decodeWavMono16(encodeWavMono16(input));

    expect(output.sampleRateHz).toBe(input.sampleRateHz);
    expect(output.samples[0]).toBe(-1);
    expect(output.samples[1]).toBeCloseTo(-0.5, 4);
    expect(output.samples[3]).toBeCloseTo(0.5, 4);
    expect(output.samples[4]).toBeCloseTo(1, 4);
  });

  it("joins clips with silence and rejects sample-rate mismatches", () => {
    const joined = joinAudioClips(
      [
        { sampleRateHz: 1000, samples: new Float32Array([0.5]) },
        { sampleRateHz: 1000, samples: new Float32Array([-0.5]) },
      ],
      2,
    );

    expect([...joined.samples]).toEqual([0.5, 0, 0, -0.5]);
    expect(() =>
      joinAudioClips(
        [
          { sampleRateHz: 1000, samples: new Float32Array([0]) },
          { sampleRateHz: 2000, samples: new Float32Array([0]) },
        ],
        0,
      ),
    ).toThrow("sample rates must match");
  });

  it("does not insert silence for empty open or close clips", () => {
    const joined = joinAudioClips([
      { sampleRateHz: 24000, samples: new Float32Array() },
      { sampleRateHz: 24000, samples: new Float32Array([0.5, -0.5]) },
      { sampleRateHz: 24000, samples: new Float32Array() },
    ]);

    expect([...joined.samples]).toEqual([0.5, -0.5]);
  });

  it("fades every channel to silence at both clip boundaries", () => {
    const faded = fadeAudioClip(
      {
        sampleRateHz: 1000,
        channelCount: 2,
        samples: Float32Array.from([1, -1, 1, -1, 1, -1]),
      },
      1,
    );

    expect([...faded.samples]).toEqual([0, 0, 1, -1, 0, 0]);
  });

  it("resamples 24 kHz clips to 48 kHz and 44.1 kHz without changing duration", () => {
    const samples = Float32Array.from({ length: 24000 }, (_, index) => index / 24000);
    const clip = { sampleRateHz: 24000, samples };

    const at48kHz = convertAudioClip(clip, { sampleRateHz: 48000, channelCount: 1 });
    const at44kHz = convertAudioClip(clip, { sampleRateHz: 44100, channelCount: 1 });

    expect(at48kHz.samples).toHaveLength(48000);
    expect(at48kHz.samples[2]).toBe(samples[1]);
    expect(at48kHz.samples[1]).toBeCloseTo(1 / 48000);
    expect(at44kHz.samples).toHaveLength(44100);
    expect(at44kHz.samples[1]).toBeCloseTo(1 / 44100);
  });

  it("duplicates mono samples into interleaved stereo during conversion", () => {
    const stereo = convertAudioClip(
      { sampleRateHz: 24000, samples: Float32Array.from([0.25, -0.5]) },
      { sampleRateHz: 24000, channelCount: 2 },
    );

    expect(stereo.channelCount).toBe(2);
    expect([...stereo.samples]).toEqual([0.25, 0.25, -0.5, -0.5]);
  });

  it("resamples mono before duplicating samples into stereo", () => {
    const stereo = convertAudioClip(
      { sampleRateHz: 1000, samples: Float32Array.from([0, 1]) },
      { sampleRateHz: 2000, channelCount: 2 },
    );

    expect(stereo.sampleRateHz).toBe(2000);
    expect([...stereo.samples]).toEqual([0, 0, 0.5, 0.5, 1, 1, 1, 1]);
  });

  it("joins stereo clips with silence in both channels", () => {
    const joined = joinAudioClips(
      [
        {
          sampleRateHz: 1000,
          channelCount: 2,
          samples: Float32Array.from([0.25, -0.25]),
        },
        {
          sampleRateHz: 1000,
          channelCount: 2,
          samples: Float32Array.from([-0.5, 0.5]),
        },
      ],
      1,
    );

    expect(joined.channelCount).toBe(2);
    expect([...joined.samples]).toEqual([0.25, -0.25, 0, 0, -0.5, 0.5]);
  });

  it("composes natural number clip IDs for supported values", () => {
    expect(phraseIdsForNumber(8)).toEqual(["number-8"]);
    expect(phraseIdsForNumber(42)).toEqual(["number-40", "number-2"]);
    expect(phraseIdsForNumber(205)).toEqual(["number-2", "number-hundred", "number-5"]);
    expect(() => phraseIdsForNumber(1000)).toThrow("between 0 and 999");
  });

  it("composes decimal number clips to tenths", () => {
    expect(phraseIdsForNumberWithTenths(12.26)).toEqual([
      "number-12",
      "point",
      "number-3",
    ]);
    expect(phraseIdsForNumberWithTenths(12)).toEqual(["number-12"]);
    expect(() => phraseIdsForNumberWithTenths(1000)).toThrow("between 0 and 999.9");
  });
});
