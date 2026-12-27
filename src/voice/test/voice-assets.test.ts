import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeWavMono16 } from "../audio-assets";
import { VOICE_PHRASES } from "../phrases";
import { createRadioClick } from "../radio-filter";
import { loadVoiceAssets } from "../voice-assets";

describe("loadVoiceAssets", () => {
  let assetDirectory: string | undefined;

  afterEach(async () => {
    if (assetDirectory !== undefined) {
      await rm(assetDirectory, { recursive: true, force: true });
      assetDirectory = undefined;
    }
  });

  it("loads, filters, converts, and fades voice clips and radio beeps", async () => {
    assetDirectory = await mkdtemp(join(tmpdir(), "iengineer-voice-assets-"));
    const sampleRateHz = 24000;
    const phraseWav = encodeWavMono16({
      sampleRateHz,
      samples: Float32Array.from([0, 0.25, -0.25, 0.5]),
    });
    await Promise.all([
      ...VOICE_PHRASES.map((phrase) =>
        writeFile(join(assetDirectory!, `${phrase.id}.wav`), phraseWav),
      ),
      writeFile(
        join(assetDirectory, "radio-open.wav"),
        encodeWavMono16(createRadioClick(sampleRateHz, 1, "open")),
      ),
      writeFile(
        join(assetDirectory, "radio-close.wav"),
        encodeWavMono16(createRadioClick(sampleRateHz, 1, "close")),
      ),
    ]);

    const clips = await loadVoiceAssets(assetDirectory);
    expect(clips.get("car-left")?.sampleRateHz).toBe(24000);
    expect(clips.get("radio-open")?.samples).toHaveLength(0);
    expect(clips.get("radio-close")?.samples).toHaveLength(0);
    expect(clips.get("car-left")?.samples[0]).toBe(0);
    expect(clips.get("car-left")?.samples.at(-1)).toBe(0);

    const convertedClips = await loadVoiceAssets(assetDirectory, {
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
