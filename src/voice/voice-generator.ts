import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { GenerateOptions } from "kokoro-js";
import { encodeWavMono16 } from "./audio-assets";
import { createRadioClick } from "./radio-filter";
import { VOICE_PHRASES } from "./phrases";

export interface GeneratedSpeech {
  audio: Float32Array;
  sampling_rate: number;
}

export interface VoiceGenerator {
  generate(text: string, options?: GenerateOptions): Promise<GeneratedSpeech>;
}

export async function generateVoiceAssets(
  generator: VoiceGenerator,
  outputDirectory: string,
): Promise<void> {
  await mkdir(outputDirectory, { recursive: true });

  let sampleRateHz: number | undefined;
  for (const phrase of VOICE_PHRASES) {
    const generated = await generator.generate(phrase.text, { voice: "af_heart" });
    if (!Number.isInteger(generated.sampling_rate) || generated.sampling_rate <= 6000) {
      throw new RangeError("Kokoro returned an unsupported sample rate");
    }
    if (generated.audio.length === 0) {
      throw new Error(`Kokoro returned empty audio for phrase ${phrase.id}`);
    }
    if (sampleRateHz !== undefined && generated.sampling_rate !== sampleRateHz) {
      throw new Error("Kokoro phrases must use the same sample rate");
    }
    sampleRateHz = generated.sampling_rate;
    await writeFile(
      join(outputDirectory, `${phrase.id}.wav`),
      encodeWavMono16({ sampleRateHz, samples: generated.audio }),
    );
  }

  if (sampleRateHz === undefined) {
    throw new Error("voice phrase manifest is empty");
  }
  const openClick = createRadioClick(sampleRateHz, 1, "open");
  const closeClick = createRadioClick(sampleRateHz, 1, "close");
  await writeFile(join(outputDirectory, "radio-open.wav"), encodeWavMono16(openClick));
  await writeFile(join(outputDirectory, "radio-close.wav"), encodeWavMono16(closeClick));
}
