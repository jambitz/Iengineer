import type { AudioClip } from "./audio-assets";

export const RADIO_FILTER_PRESETS = ["light", "medium", "heavy"] as const;
export type RadioFilterPreset = (typeof RADIO_FILTER_PRESETS)[number];

export const RADIO_BEEP_PRESETS = ["none", "single", "double", "squelch"] as const;
export type RadioBeepPreset = (typeof RADIO_BEEP_PRESETS)[number];

interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

interface FilterSettings {
  lowHz: number;
  highHz: number;
  stages: number;
  threshold: number;
  ratio: number;
  saturationDrive: number;
}

const FILTER_SETTINGS: Record<RadioFilterPreset, FilterSettings> = {
  light: {
    lowHz: 300,
    highHz: 3000,
    stages: 1,
    threshold: 0.4,
    ratio: 3,
    saturationDrive: 1.4,
  },
  medium: {
    lowHz: 400,
    highHz: 2800,
    stages: 2,
    threshold: 0.34,
    ratio: 4,
    saturationDrive: 1.8,
  },
  heavy: {
    lowHz: 500,
    highHz: 2500,
    stages: 2,
    threshold: 0.25,
    ratio: 8,
    saturationDrive: 2.5,
  },
};

const CLICK_DURATION_MS = 6;
const SINGLE_BEEP_DURATION_MS = 70;
const DOUBLE_TONE_DURATION_MS = 55;
const DOUBLE_TONE_GAP_MS = 30;
const SQUELCH_DURATION_MS = 75;
const STATIC_BED_DURATION_MS = 5000;

function coefficients(cutoffHz: number, sampleRateHz: number, highPass: boolean): BiquadCoefficients {
  const omega = (2 * Math.PI * cutoffHz) / sampleRateHz;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / Math.SQRT2;
  const a0 = 1 + alpha;
  const scale = highPass ? (1 + cosine) / 2 : (1 - cosine) / 2;
  return {
    b0: scale / a0,
    b1: (highPass ? -(1 + cosine) : 1 - cosine) / a0,
    b2: scale / a0,
    a1: (-2 * cosine) / a0,
    a2: (1 - alpha) / a0,
  };
}

interface BiquadStageState {
  state1: number;
  state2: number;
}

export interface StreamingRadioFilter {
  process(samples: Float32Array): Float32Array;
}

function filterWithState(
  samples: Float32Array,
  coeff: BiquadCoefficients,
  state: BiquadStageState,
): Float32Array {
  const output = new Float32Array(samples.length);
  let { state1, state2 } = state;
  for (let index = 0; index < samples.length; index += 1) {
    const input = samples[index];
    if (input === undefined || !Number.isFinite(input)) {
      throw new RangeError("audio samples must be finite");
    }
    const result = coeff.b0 * input + state1;
    state1 = coeff.b1 * input - coeff.a1 * result + state2;
    state2 = coeff.b2 * input - coeff.a2 * result;
    output[index] = result;
  }
  state.state1 = state1;
  state.state2 = state2;
  return output;
}

function filterStagesWithState(
  samples: Float32Array,
  coeff: BiquadCoefficients,
  states: readonly BiquadStageState[],
): Float32Array {
  let output = samples;
  for (const state of states) {
    output = filterWithState(output, coeff, state);
  }
  return output;
}

function createStageStates(stages: number): BiquadStageState[] {
  return Array.from({ length: stages }, () => ({ state1: 0, state2: 0 }));
}

function validateIntensity(intensity: number): void {
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
    throw new RangeError("radio intensity must be between 0 and 1");
  }
}

function validateSampleRate(sampleRateHz: number): void {
  if (!Number.isInteger(sampleRateHz) || sampleRateHz <= 0) {
    throw new RangeError("sample rate must be a positive integer");
  }
}

export function isRadioFilterPreset(value: string): value is RadioFilterPreset {
  return RADIO_FILTER_PRESETS.some((preset) => preset === value);
}

export function isRadioBeepPreset(value: string): value is RadioBeepPreset {
  return RADIO_BEEP_PRESETS.some((preset) => preset === value);
}

export function resolveRadioBeepPreset(value: string | undefined): RadioBeepPreset {
  const preset = value ?? "none";
  if (!isRadioBeepPreset(preset)) {
    throw new RangeError(
      "IENGINEER_RADIO_BEEP must be none, single, double, or squelch",
    );
  }
  return preset;
}

export function createStreamingRadioFilter(
  sampleRateHz: number,
  preset: RadioFilterPreset,
  intensity = 1,
): StreamingRadioFilter {
  validateIntensity(intensity);
  if (!Number.isInteger(sampleRateHz) || sampleRateHz <= 2 * FILTER_SETTINGS.light.highHz) {
    throw new RangeError("sample rate must be an integer above 6000 Hz");
  }
  const settings = FILTER_SETTINGS[preset];
  if (settings === undefined) {
    throw new RangeError(`unknown radio filter preset: ${preset}`);
  }
  if (intensity === 0) {
    return { process: (samples) => samples.slice() };
  }

  const highPassCoeff = coefficients(settings.lowHz, sampleRateHz, true);
  const lowPassCoeff = coefficients(settings.highHz, sampleRateHz, false);
  const highPassStates = createStageStates(settings.stages);
  const lowPassStates = createStageStates(settings.stages);
  const saturationScale = Math.tanh(settings.saturationDrive);

  return {
    process(samples: Float32Array): Float32Array {
      const highPassed = filterStagesWithState(samples, highPassCoeff, highPassStates);
      const bandPassed = filterStagesWithState(highPassed, lowPassCoeff, lowPassStates);
      const output = new Float32Array(samples.length);
      for (let index = 0; index < samples.length; index += 1) {
        const dry = samples[index];
        const band = bandPassed[index];
        if (dry === undefined || band === undefined) {
          throw new Error("audio sample index is out of range");
        }
        const magnitude = Math.abs(band);
        const compressed =
          magnitude > settings.threshold
            ? Math.sign(band) *
              (settings.threshold + (magnitude - settings.threshold) / settings.ratio)
            : band;
        const saturated = Math.tanh(compressed * settings.saturationDrive) / saturationScale;
        output[index] = dry * (1 - intensity) + saturated * intensity;
      }
      return output;
    },
  };
}

export function applyRadioFilter(
  samples: Float32Array,
  sampleRateHz: number,
  preset: RadioFilterPreset,
  intensity = 1,
): Float32Array {
  return createStreamingRadioFilter(sampleRateHz, preset, intensity).process(samples);
}

export function createRadioBeep(
  sampleRateHz: number,
  preset: RadioBeepPreset,
): AudioClip {
  validateSampleRate(sampleRateHz);
  if (!isRadioBeepPreset(preset)) {
    throw new RangeError(`unknown radio beep preset: ${preset}`);
  }

  if (preset === "none") {
    return { sampleRateHz, samples: new Float32Array(0) };
  }
  if (preset === "single") {
    return {
      sampleRateHz,
      samples: createTone(sampleRateHz, SINGLE_BEEP_DURATION_MS, 1850),
    };
  }
  if (preset === "double") {
    const toneSamples = createTone(sampleRateHz, DOUBLE_TONE_DURATION_MS, 1450);
    const secondTone = createTone(sampleRateHz, DOUBLE_TONE_DURATION_MS, 2050);
    const gapSamples = Math.round((sampleRateHz * DOUBLE_TONE_GAP_MS) / 1000);
    const samples = new Float32Array(toneSamples.length * 2 + gapSamples);
    samples.set(toneSamples);
    samples.set(secondTone, toneSamples.length + gapSamples);
    return { sampleRateHz, samples };
  }
  return {
    sampleRateHz,
    samples: createNoiseBurst(sampleRateHz, SQUELCH_DURATION_MS, 0x5e71c4, 0.3),
  };
}

export function createRadioStaticBed(
  sampleRateHz: number,
  durationMs = STATIC_BED_DURATION_MS,
): AudioClip {
  validateSampleRate(sampleRateHz);
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new RangeError("static bed duration must be positive");
  }
  const sampleCount = Math.max(1, Math.round((sampleRateHz * durationMs) / 1000));
  const samples = createNoise(sampleCount, 0x71a71c, 0.2);
  return { sampleRateHz, samples };
}

export function createRadioClick(
  sampleRateHz: number,
  intensity: number,
  kind: "open" | "close" = "open",
): AudioClip {
  validateIntensity(intensity);
  validateSampleRate(sampleRateHz);
  const sampleCount = Math.round((sampleRateHz * CLICK_DURATION_MS) / 1000);
  const samples = new Float32Array(sampleCount);
  const clickFrequencyHz = kind === "open" ? 1800 : 1200;
  for (let index = 0; index < sampleCount; index += 1) {
    const envelope = Math.exp((-8 * index) / sampleCount);
    samples[index] =
      intensity *
      0.25 *
      envelope *
      Math.sin((2 * Math.PI * clickFrequencyHz * index) / sampleRateHz);
  }
  return { sampleRateHz, samples };
}

function createTone(
  sampleRateHz: number,
  durationMs: number,
  frequencyHz: number,
): Float32Array {
  const sampleCount = Math.round((sampleRateHz * durationMs) / 1000);
  const attackSamples = Math.max(1, Math.round((sampleRateHz * 4) / 1000));
  const releaseSamples = Math.max(1, Math.round((sampleRateHz * 12) / 1000));
  const samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const attack = Math.min(1, index / attackSamples);
    const release = Math.min(1, (sampleCount - index - 1) / releaseSamples);
    const envelope = Math.max(0, Math.min(attack, release));
    samples[index] =
      0.28 *
      envelope *
      Math.sin((2 * Math.PI * frequencyHz * index) / sampleRateHz);
  }
  return samples;
}

function createNoiseBurst(
  sampleRateHz: number,
  durationMs: number,
  seed: number,
  amplitude: number,
): Float32Array {
  const samples = createNoise(
    Math.round((sampleRateHz * durationMs) / 1000),
    seed,
    amplitude,
  );
  const attackSamples = Math.max(1, Math.round((sampleRateHz * 2) / 1000));
  const releaseSamples = Math.max(1, Math.round((sampleRateHz * 20) / 1000));
  samples.forEach((sample, index) => {
    const attack = Math.min(1, index / attackSamples);
    const release = Math.min(1, (samples.length - index - 1) / releaseSamples);
    samples[index] = sample * Math.max(0, Math.min(attack, release));
  });
  return samples;
}

function createNoise(sampleCount: number, seed: number, amplitude: number): Float32Array {
  const samples = new Float32Array(sampleCount);
  let state = seed >>> 0;
  for (let index = 0; index < samples.length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    samples[index] = (((state >>> 0) / 0xffffffff) * 2 - 1) * amplitude;
  }
  return samples;
}
