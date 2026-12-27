import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encodeWavMono16 } from "./audio-assets";
import type { LiveClip } from "./live-voice-generator";
import type { VoicePhrase } from "./phrases";
import { createRadioClick } from "./radio-filter";

const ONES = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
  "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
  "seventeen", "eighteen", "nineteen",
];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SPELLINGS: Record<string, string> = { chequered: "checkered", litres: "liters" };

function numberWords(value: number): string {
  if (value < 20) return ONES[value]!;
  const tens = TENS[Math.floor(value / 10) - 2]!;
  return value % 10 === 0 ? tens : `${tens} ${ONES[value % 10]!}`;
}

export function normalizeSpoken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .map((word) => (/^\d{1,2}$/.test(word) ? numberWords(Number(word)) : (SPELLINGS[word] ?? word)))
    .join(" ");
}

/** Removes leading and trailing near-silence, keeping a short margin. */
export function trimSilence(samples: Float32Array, sampleRateHz: number): Float32Array {
  const threshold = 0.01;
  const margin = Math.round(sampleRateHz * 0.02);
  const first = samples.findIndex((sample) => Math.abs(sample) > threshold);
  if (first === -1) return new Float32Array(0);
  let last = samples.length - 1;
  while (Math.abs(samples[last]!) <= threshold) last -= 1;
  return samples.slice(Math.max(0, first - margin), Math.min(samples.length, last + margin + 1));
}

export interface VerifiedVoiceOptions {
  directory: string;
  phrases: readonly VoicePhrase[];
  model: string;
  voiceName: string;
  generate: (text: string) => Promise<LiveClip>;
  /** Maximum number of phrases to attempt in this run. */
  limit?: number;
  attempts?: number;
  delayMs?: number;
  log?: (message: string) => void;
}

export interface VerifiedVoiceResult {
  accepted: string[];
  cached: string[];
  rejected: string[];
  stoppedByQuota: boolean;
}

export function isQuotaError(error: unknown): boolean {
  return /429|quota|resource.?exhausted|rate.?limit/i.test(String(error));
}

export async function generateVerifiedVoices(
  options: VerifiedVoiceOptions,
): Promise<VerifiedVoiceResult> {
  const { directory, phrases, model, voiceName, log = () => undefined } = options;
  const attempts = options.attempts ?? 3;
  const reviewDirectory = join(directory, "review");
  const manifestPath = join(directory, "manifest.json");
  await mkdir(reviewDirectory, { recursive: true });
  const manifest = await readManifest(manifestPath);
  const result: VerifiedVoiceResult = { accepted: [], cached: [], rejected: [], stoppedByQuota: false };
  let attempted = 0;
  let requested = false;

  for (const phrase of phrases) {
    const key = JSON.stringify([phrase.text, voiceName, model]);
    if (manifest[phrase.id] === key && (await exists(join(directory, `${phrase.id}.wav`)))) {
      result.cached.push(phrase.id);
      continue;
    }
    if (options.limit !== undefined && attempted >= options.limit) break;
    attempted += 1;

    let accepted = false;
    let errors = 0;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts && !accepted; attempt += 1) {
      if (requested) await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 0));
      requested = true;
      try {
        const clip = await options.generate(phrase.text);
        const samples = trimSilence(clip.audio, clip.sampling_rate);
        const wav = encodeWavMono16({ sampleRateHz: clip.sampling_rate, samples });
        // A missing transcription never matches, so it counts as unverified.
        accepted = samples.length > 0 && normalizeSpoken(clip.transcript) === normalizeSpoken(phrase.text);
        if (accepted) {
          await writeFile(join(directory, `${phrase.id}.wav`), wav);
          await writeRadioClicks(directory, clip.sampling_rate);
          manifest[phrase.id] = key;
          await writeFile(`${manifestPath}.tmp`, JSON.stringify(manifest, null, 2));
          await rename(`${manifestPath}.tmp`, manifestPath);
          log(`ok      ${phrase.id}`);
        } else {
          await writeFile(join(reviewDirectory, `${phrase.id}.wav`), wav);
          log(`retry   ${phrase.id}: heard "${clip.transcript}" (${attempt}/${attempts})`);
        }
      } catch (error) {
        if (isQuotaError(error)) {
          result.stoppedByQuota = true;
          log(`stopped by quota: ${String(error)}`);
          return result;
        }
        errors += 1;
        lastError = error;
        log(`error   ${phrase.id}: ${String(error)} (${attempt}/${attempts})`);
      }
    }
    // Every attempt failing to run means a setup problem (key, model, network).
    if (errors === attempts) throw lastError;
    (accepted ? result.accepted : result.rejected).push(phrase.id);
  }
  return result;
}

async function writeRadioClicks(directory: string, sampleRateHz: number): Promise<void> {
  for (const side of ["open", "close"] as const) {
    await writeFile(
      join(directory, `radio-${side}.wav`),
      encodeWavMono16(createRadioClick(sampleRateHz, 1, side)),
    );
  }
}

async function readManifest(path: string): Promise<Record<string, string>> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Record<string, string>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

async function exists(path: string): Promise<boolean> {
  return readFile(path).then(() => true, () => false);
}
