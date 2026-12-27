import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  convertAudioClip,
  decodeWavMono16,
  fadeAudioClip,
  RADIO_STATIC_CLIP_ID,
  RADIO_CLOSE_CLIP_ID,
  RADIO_OPEN_CLIP_ID,
  type AudioOutputFormat,
  type AudioClip,
} from "./audio-assets";
import {
  applyRadioFilter,
  createRadioBeep,
  createRadioStaticBed,
  type RadioBeepPreset,
  type RadioFilterPreset,
} from "./radio-filter";
import { VOICE_PHRASES } from "./phrases";

export interface LoadVoiceAssetsOptions {
  outputFormat?: AudioOutputFormat;
  filterPreset?: RadioFilterPreset;
  beepPreset?: RadioBeepPreset;
  intensity?: number;
}

export async function loadVoiceAssets(
  directory: string,
  options: LoadVoiceAssetsOptions = {},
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
  const filterPreset = options.filterPreset ?? "medium";
  const beepPreset = options.beepPreset ?? "none";
  const intensity = options.intensity ?? 1;
  const generatedEntries: readonly (readonly [string, AudioClip])[] = [
    [RADIO_OPEN_CLIP_ID, createRadioBeep(sampleRateHz, beepPreset)],
    [RADIO_CLOSE_CLIP_ID, createRadioBeep(sampleRateHz, beepPreset)],
    ...(filterPreset === "heavy"
      ? [[RADIO_STATIC_CLIP_ID, createRadioStaticBed(sampleRateHz)] as const]
      : []),
  ];
  const allEntries = [...entries, ...generatedEntries];
  if (allEntries.some(([, clip]) => clip.sampleRateHz !== sampleRateHz)) {
    throw new Error("voice clips must use the same sample rate");
  }
  return new Map(
    allEntries.map(([id, clip]) => {
      const filteredClip: AudioClip = {
        ...clip,
        samples: applyRadioFilter(clip.samples, sampleRateHz, filterPreset, intensity),
      };
      const outputClip =
        options.outputFormat === undefined
          ? filteredClip
          : convertAudioClip(filteredClip, options.outputFormat);
      return [id, fadeAudioClip(outputClip)] as const;
    }),
  );
}
