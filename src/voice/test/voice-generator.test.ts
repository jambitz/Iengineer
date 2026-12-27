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

  it("writes filtered phrase WAVs and radio click assets using Kokoro audio output", async () => {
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

    await generateVoiceAssets(generator, outputDirectory, 0);

    const phrase = decodeWavMono16(await readFile(join(outputDirectory, "car-left.wav")));
    const openClick = decodeWavMono16(await readFile(join(outputDirectory, "radio-open.wav")));
    const closeClick = decodeWavMono16(await readFile(join(outputDirectory, "radio-close.wav")));
    const clips = await loadVoiceAssets(outputDirectory);
    expect(texts).toContain("Car left");
    expect(phrase.sampleRateHz).toBe(24000);
    expect(phrase.samples.length).toBe(4);
    expect(openClick.samples.length).toBeGreaterThan(0);
    expect(closeClick.samples.length).toBeGreaterThan(0);
    expect(clips.get("car-left")?.sampleRateHz).toBe(24000);

    const convertedClips = await loadVoiceAssets(outputDirectory, {
      sampleRateHz: 48000,
      channelCount: 2,
    });
    const convertedPhrase = convertedClips.get("car-left");
    expect(convertedPhrase?.sampleRateHz).toBe(48000);
    expect(convertedPhrase?.channelCount).toBe(2);
    expect(convertedPhrase?.samples).toHaveLength(16);
  });
});
