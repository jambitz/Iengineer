import {
  convertAudioClip,
  fadeAudioClip,
  type AudioClip,
  type AudioOutputFormat,
} from "./audio-assets";
import {
  applyRadioFilter,
  createRadioBeep,
  createRadioStaticBed,
  createStreamingRadioFilter,
  type RadioBeepPreset,
  type RadioFilterPreset,
  type StreamingRadioFilter,
} from "./radio-filter";

export interface StreamingRadioProcessorOptions {
  inputSampleRateHz: number;
  outputFormat: AudioOutputFormat;
  filterPreset: RadioFilterPreset;
  beepPreset: RadioBeepPreset;
  intensity?: number;
  fadeDurationMs?: number;
  staticBedGain?: number;
}

export interface StreamingRadioProcessor {
  getOpeningClip(): AudioClip;
  getClosingClip(): AudioClip;
  processChunk(chunk: AudioClip): AudioClip;
}

export function createStreamingRadioProcessor(
  options: StreamingRadioProcessorOptions,
): StreamingRadioProcessor {
  const intensity = options.intensity ?? 1;
  const fadeDurationMs = options.fadeDurationMs ?? 5;
  const staticBedGain = options.staticBedGain ?? 0.025;
  const { outputFormat, filterPreset, beepPreset } = options;

  let inputSampleRateHz = options.inputSampleRateHz;
  let filter: StreamingRadioFilter = createStreamingRadioFilter(
    inputSampleRateHz,
    filterPreset,
    intensity,
  );
  let staticBed: Float32Array | undefined =
    filterPreset === "heavy"
      ? applyRadioFilter(
          createRadioStaticBed(inputSampleRateHz).samples,
          inputSampleRateHz,
          filterPreset,
          intensity,
        )
      : undefined;
  let staticBedOffset = 0;
  let resamplePhase = 0;
  let previousSample = 0;
  let hasPreviousSample = false;
  let fadedIn = false;
  const fadeFrames = Math.max(
    1,
    Math.round((outputFormat.sampleRateHz * fadeDurationMs) / 1000),
  );

  const buildBeepClip = (): AudioClip => {
    const raw = createRadioBeep(inputSampleRateHz, beepPreset);
    if (raw.samples.length === 0) {
      return outputFormat.channelCount === 1
        ? { sampleRateHz: outputFormat.sampleRateHz, samples: new Float32Array(0) }
        : {
            sampleRateHz: outputFormat.sampleRateHz,
            channelCount: 2,
            samples: new Float32Array(0),
          };
    }
    const filtered: AudioClip = {
      sampleRateHz: inputSampleRateHz,
      samples: applyRadioFilter(raw.samples, inputSampleRateHz, filterPreset, intensity),
    };
    return fadeAudioClip(convertAudioClip(filtered, outputFormat), fadeDurationMs);
  };

  const resetForSampleRate = (nextRateHz: number): void => {
    inputSampleRateHz = nextRateHz;
    filter = createStreamingRadioFilter(inputSampleRateHz, filterPreset, intensity);
    staticBed =
      filterPreset === "heavy"
        ? applyRadioFilter(
            createRadioStaticBed(inputSampleRateHz).samples,
            inputSampleRateHz,
            filterPreset,
            intensity,
          )
        : undefined;
    staticBedOffset = 0;
    resamplePhase = 0;
    previousSample = 0;
    hasPreviousSample = false;
  };

  return {
    getOpeningClip: buildBeepClip,
    getClosingClip: buildBeepClip,
    processChunk(chunk: AudioClip): AudioClip {
      if ((chunk.channelCount ?? 1) !== 1) {
        throw new RangeError("streaming radio input chunks must be mono");
      }
      if (chunk.samples.length === 0) {
        return outputFormat.channelCount === 1
          ? { sampleRateHz: outputFormat.sampleRateHz, samples: new Float32Array(0) }
          : {
              sampleRateHz: outputFormat.sampleRateHz,
              channelCount: 2,
              samples: new Float32Array(0),
            };
      }
      if (chunk.sampleRateHz !== inputSampleRateHz) {
        resetForSampleRate(chunk.sampleRateHz);
      }

      const filtered = filter.process(chunk.samples);
      if (staticBed !== undefined && staticBed.length > 0) {
        for (let i = 0; i < filtered.length; i += 1) {
          const bedSample = staticBed[staticBedOffset] ?? 0;
          filtered[i] = Math.max(-1, Math.min(1, filtered[i]! + bedSample * staticBedGain));
          staticBedOffset = (staticBedOffset + 1) % staticBed.length;
        }
      }

      let monoOut: Float32Array;
      if (inputSampleRateHz === outputFormat.sampleRateHz) {
        monoOut = filtered;
      } else {
        const step = inputSampleRateHz / outputFormat.sampleRateHz;
        const outSamples: number[] = [];
        let position = resamplePhase;
        while (position < filtered.length) {
          const base = Math.floor(position);
          const frac = position - base;
          const first =
            base < 0
              ? (hasPreviousSample ? previousSample : (filtered[0] ?? 0))
              : (filtered[base] ?? 0);
          const second =
            base + 1 < filtered.length
              ? (filtered[base + 1] ?? first)
              : first;
          outSamples.push(first + (second - first) * frac);
          position += step;
        }
        resamplePhase = position - filtered.length;
        previousSample = filtered[filtered.length - 1] ?? previousSample;
        hasPreviousSample = true;
        monoOut = Float32Array.from(outSamples);
      }

      if (!fadedIn && monoOut.length > 0) {
        const limit = Math.min(fadeFrames, monoOut.length);
        for (let frame = 0; frame < limit; frame += 1) {
          const gain = frame / fadeFrames;
          monoOut[frame] = gain === 0 ? 0 : monoOut[frame]! * gain;
        }
        fadedIn = true;
      }

      if (outputFormat.channelCount === 1) {
        return { sampleRateHz: outputFormat.sampleRateHz, samples: monoOut };
      }
      const stereo = new Float32Array(monoOut.length * 2);
      for (let frame = 0; frame < monoOut.length; frame += 1) {
        const sample = monoOut[frame] ?? 0;
        stereo[frame * 2] = sample;
        stereo[frame * 2 + 1] = sample;
      }
      return {
        sampleRateHz: outputFormat.sampleRateHz,
        channelCount: 2,
        samples: stereo,
      };
    },
  };
}
