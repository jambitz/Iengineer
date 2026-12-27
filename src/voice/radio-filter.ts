import type { AudioClip } from "./audio-assets";

const BANDPASS_LOW_HZ = 300;
const BANDPASS_HIGH_HZ = 3000;
const CLICK_DURATION_MS = 6;

interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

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

function filter(samples: Float32Array, coeff: BiquadCoefficients): Float32Array {
  const output = new Float32Array(samples.length);
  let state1 = 0;
  let state2 = 0;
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
  return output;
}

function validateIntensity(intensity: number): void {
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
    throw new RangeError("radio intensity must be between 0 and 1");
  }
}

export function applyRadioFilter(
  samples: Float32Array,
  sampleRateHz: number,
  intensity = 1,
): Float32Array {
  validateIntensity(intensity);
  if (!Number.isInteger(sampleRateHz) || sampleRateHz <= 2 * BANDPASS_HIGH_HZ) {
    throw new RangeError("sample rate must be an integer above 6000 Hz");
  }
  if (intensity === 0) {
    return samples.slice();
  }

  const highPassed = filter(samples, coefficients(BANDPASS_LOW_HZ, sampleRateHz, true));
  const bandPassed = filter(highPassed, coefficients(BANDPASS_HIGH_HZ, sampleRateHz, false));
  const output = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const dry = samples[index];
    const band = bandPassed[index];
    if (dry === undefined || band === undefined) {
      throw new Error("audio sample index is out of range");
    }
    const magnitude = Math.abs(band);
    const compressed =
      magnitude > 0.4 ? Math.sign(band) * (0.4 + (magnitude - 0.4) / 3) : band;
    const saturated = Math.tanh(compressed * 1.4) / Math.tanh(1.4);
    output[index] = dry * (1 - intensity) + saturated * intensity;
  }
  return output;
}

export function createRadioClick(
  sampleRateHz: number,
  intensity: number,
  kind: "open" | "close" = "open",
): AudioClip {
  validateIntensity(intensity);
  if (!Number.isInteger(sampleRateHz) || sampleRateHz <= 0) {
    throw new RangeError("sample rate must be a positive integer");
  }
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
