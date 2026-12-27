import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { decodeWavMono16 } from "../audio-assets";
import { generateVoiceAssets, type VoiceGenerator } from "../voice-generator";
import { loadVoiceAssets } from "../voice-assets";

describe("generateVoiceAssets", () => {
  let outputDirectory: string | undefined;

  afterEach(async () => {
    if (outputDirectory !== undefined) {
      await rm(outputDirectory, { recursive: true, force: true });
      outputDirectory = undefined;
    }
  });

  it("writes raw phrase WAVs and radio click assets using Kokoro audio output", async () => {
    outputDirectory = await mkdtemp(join(tmpdir(), "iengineer-voices-"));
    const texts: string[] = [];
    const generator: VoiceGenerator = {
      async generate(text) {
        texts.push(text);
        return {
          audio: Float32Array.from([0, 0.25, -0.25, 0.5]),
          sampling_rate: 24000,
        };
      },
    };

    await generateVoiceAssets(generator, outputDirectory);

    const phrase = decodeWavMono16(await readFile(join(outputDirectory, "car-left.wav")));
    const openClick = decodeWavMono16(await readFile(join(outputDirectory, "radio-open.wav")));
    const closeClick = decodeWavMono16(await readFile(join(outputDirectory, "radio-close.wav")));
    const clips = await loadVoiceAssets(outputDirectory);
    expect(texts).toContain("Car left");
    expect(phrase.sampleRateHz).toBe(24000);
    expect(phrase.samples.length).toBe(4);
    expect([...phrase.samples]).toEqual([0, 0.25, -0.25, 0.5]);
    expect(openClick.samples.length).toBeGreaterThan(0);
    expect(closeClick.samples.length).toBeGreaterThan(0);
    expect(clips.get("car-left")?.sampleRateHz).toBe(24000);
    expect(clips.get("radio-open")?.samples).toHaveLength(0);
    expect(clips.get("radio-close")?.samples).toHaveLength(0);
    expect(clips.get("car-left")?.samples[0]).toBe(0);
    expect(clips.get("car-left")?.samples.at(-1)).toBe(0);

    const convertedClips = await loadVoiceAssets(outputDirectory, {
      outputFormat: { sampleRateHz: 48000, channelCount: 2 },
      filterPreset: "heavy",
      beepPreset: "double",
    });
    const convertedPhrase = convertedClips.get("car-left");
    expect(convertedPhrase?.sampleRateHz).toBe(48000);
    expect(convertedPhrase?.channelCount).toBe(2);
    expect(convertedPhrase?.samples).toHaveLength(16);
    expect(convertedClips.get("radio-open")?.sampleRateHz).toBe(48000);
    expect(convertedClips.get("radio-open")?.samples.length).toBeGreaterThan(0);
    expect(convertedClips.get("radio-close")?.samples.length).toBe(
      convertedClips.get("radio-open")?.samples.length,
    );
    expect(convertedClips.get("radio-open")?.samples[0]).toBe(0);
    expect(convertedClips.get("radio-open")?.samples.at(-1)).toBe(0);
    expect(convertedClips.get("radio-close")?.samples[0]).toBe(0);
    expect(convertedClips.get("radio-close")?.samples.at(-1)).toBe(0);
    expect(convertedClips.has("radio-static")).toBe(true);
  });
});
