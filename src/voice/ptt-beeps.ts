import type { AudioClip, AudioOutputFormat } from "./audio-assets";

const TONE_MS = 60;
const GAP_MS = 50;
const FADE_MS = 5;
const FREQUENCY_HZ = 1600;
const VOLUME = 0.25;

/** One beep when the radio opens, two when the button is released. */
export function createPttBeeps(format: AudioOutputFormat): { press: AudioClip; release: AudioClip } {
  const { sampleRateHz } = format;
  const channelCount = format.channelCount ?? 1;
  const frames = (ms: number) => Math.round((sampleRateHz * ms) / 1000);
  const toneFrames = frames(TONE_MS);
  const fadeFrames = frames(FADE_MS);

  const build = (count: number): AudioClip => {
    const total = count * toneFrames + (count - 1) * frames(GAP_MS);
    const samples = new Float32Array(total * channelCount);
    for (let beep = 0; beep < count; beep += 1) {
      const start = beep * (toneFrames + frames(GAP_MS));
      for (let i = 0; i < toneFrames; i += 1) {
        const fade = Math.min(1, i / fadeFrames, (toneFrames - 1 - i) / fadeFrames);
        const value = VOLUME * fade * Math.sin((2 * Math.PI * FREQUENCY_HZ * i) / sampleRateHz);
        samples.fill(value, (start + i) * channelCount, (start + i + 1) * channelCount);
      }
    }
    return { sampleRateHz, samples, channelCount };
  };

  return { press: build(1), release: build(2) };
}
