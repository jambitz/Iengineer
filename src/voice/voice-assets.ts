import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  convertAudioClip,
  decodeWavMono16,
  RADIO_CLOSE_CLIP_ID,
  RADIO_OPEN_CLIP_ID,
  type AudioOutputFormat,
  type AudioClip,
} from "./audio-assets";
import { VOICE_PHRASES } from "./phrases";

export async function loadVoiceAssets(
  directory: string,
  outputFormat?: AudioOutputFormat,
): Promise<ReadonlyMap<string, AudioClip>> {
  const clipIds = [
    RADIO_OPEN_CLIP_ID,
    ...VOICE_PHRASES.map((phrase) => phrase.id),
    RADIO_CLOSE_CLIP_ID,
  ];
  const entries = await Promise.all(
    clipIds.map(async (id) => {
      const clip = decodeWavMono16(await readFile(join(directory, `${id}.wav`)));
      return [id, clip] as const;
    }),
  );
  const sampleRateHz = entries[0]?.[1].sampleRateHz;
  if (sampleRateHz === undefined) {
    throw new Error("voice clip manifest is empty");
  }
  if (entries.some(([, clip]) => clip.sampleRateHz !== sampleRateHz)) {
    throw new Error("voice clips must use the same sample rate");
  }
  if (outputFormat !== undefined) {
    return new Map(
      entries.map(([id, clip]) => [id, convertAudioClip(clip, outputFormat)] as const),
    );
  }
  return new Map(entries);
}
