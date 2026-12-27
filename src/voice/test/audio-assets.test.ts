import { describe, expect, it } from "vitest";
import { decodeWavMono16, encodeWavMono16, joinAudioClips } from "../audio-assets";
import { phraseIdsForNumber } from "../phrases";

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

  it("composes natural number clip IDs for supported values", () => {
    expect(phraseIdsForNumber(8)).toEqual(["number-8"]);
    expect(phraseIdsForNumber(42)).toEqual(["number-40", "number-2"]);
    expect(phraseIdsForNumber(205)).toEqual(["number-2", "number-hundred", "number-5"]);
    expect(() => phraseIdsForNumber(1000)).toThrow("between 0 and 999");
  });
});
