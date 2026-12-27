export interface AudioClip {
  sampleRateHz: number;
  channelCount?: 1 | 2;
  samples: Float32Array;
}

export interface AudioOutputFormat {
  sampleRateHz: number;
  channelCount: 1 | 2;
}

export const RADIO_OPEN_CLIP_ID = "radio-open";
export const RADIO_CLOSE_CLIP_ID = "radio-close";
export const RADIO_STATIC_CLIP_ID = "radio-static";

const WAV_HEADER_BYTES = 44;
const PCM_BIT_DEPTH = 16;
const PCM_BYTES_PER_SAMPLE = PCM_BIT_DEPTH / 8;

export function joinAudioClips(
  clips: readonly AudioClip[],
  silenceMs = 30,
): AudioClip {
  const first = clips[0];
  if (first === undefined) {
    throw new RangeError("at least one audio clip is required");
  }
  if (!Number.isInteger(first.sampleRateHz) || first.sampleRateHz <= 0) {
    throw new RangeError("sample rate must be a positive integer");
  }
  if (!Number.isFinite(silenceMs) || silenceMs < 0) {
    throw new RangeError("silence duration must be a non-negative number");
  }
  if (clips.some((clip) => clip.sampleRateHz !== first.sampleRateHz)) {
    throw new RangeError("sample rates must match");
  }
  const channelCount = getChannelCount(first);
  if (clips.some((clip) => getChannelCount(clip) !== channelCount)) {
    throw new RangeError("channel counts must match");
  }
  const nonEmptyClips = clips.filter((clip) => clip.samples.length > 0);

  const silenceSamples =
    Math.round((first.sampleRateHz * silenceMs) / 1000) * channelCount;
  const sampleCount =
    nonEmptyClips.reduce((total, clip) => total + clip.samples.length, 0) +
    silenceSamples * Math.max(0, nonEmptyClips.length - 1);
  const samples = new Float32Array(sampleCount);
  let offset = 0;
  for (const [index, clip] of nonEmptyClips.entries()) {
    samples.set(clip.samples, offset);
    offset += clip.samples.length;
    if (index < nonEmptyClips.length - 1) {
      offset += silenceSamples;
    }
  }
  return withChannelCount(first.sampleRateHz, channelCount, samples);
}

export function mixAudioBed(
  clip: AudioClip,
  bed: AudioClip,
  startFrame: number,
  endFrame: number,
  gain = 0.025,
): AudioClip {
  const channelCount = getChannelCount(clip);
  if (
    bed.sampleRateHz !== clip.sampleRateHz ||
    getChannelCount(bed) !== channelCount
  ) {
    throw new RangeError("audio bed format must match the transmission");
  }
  const frameCount = clip.samples.length / channelCount;
  const bedFrameCount = bed.samples.length / channelCount;
  if (
    !Number.isInteger(startFrame) ||
    !Number.isInteger(endFrame) ||
    startFrame < 0 ||
    endFrame < startFrame ||
    endFrame > frameCount ||
    bedFrameCount === 0
  ) {
    throw new RangeError("audio bed frame range is invalid");
  }
  if (!Number.isFinite(gain) || gain < 0) {
    throw new RangeError("audio bed gain must be non-negative");
  }

  const samples = clip.samples.slice();
  for (let frame = startFrame; frame < endFrame; frame += 1) {
    const bedFrame = (frame - startFrame) % bedFrameCount;
    for (let channel = 0; channel < channelCount; channel += 1) {
      const sampleIndex = frame * channelCount + channel;
      const bedSampleIndex = bedFrame * channelCount + channel;
      const sample = samples[sampleIndex];
      const bedSample = bed.samples[bedSampleIndex];
      if (sample === undefined || bedSample === undefined) {
        throw new Error("audio bed sample index is out of range");
      }
      samples[sampleIndex] = Math.max(-1, Math.min(1, sample + bedSample * gain));
    }
  }
  return withChannelCount(clip.sampleRateHz, channelCount, samples);
}

export function convertAudioClip(
  clip: AudioClip,
  outputFormat: AudioOutputFormat,
): AudioClip {
  if (!Number.isInteger(outputFormat.sampleRateHz) || outputFormat.sampleRateHz <= 0) {
    throw new RangeError("output sample rate must be a positive integer");
  }
  if (outputFormat.channelCount !== 1 && outputFormat.channelCount !== 2) {
    throw new RangeError("output channel count must be one or two");
  }

  const resampled = resampleAudioClip(clip, outputFormat.sampleRateHz);
  const inputChannelCount = getChannelCount(resampled);
  if (inputChannelCount === outputFormat.channelCount) {
    return resampled;
  }
  if (inputChannelCount !== 1 || outputFormat.channelCount !== 2) {
    throw new RangeError("only mono-to-stereo channel conversion is supported");
  }

  const stereoSamples = new Float32Array(resampled.samples.length * 2);
  resampled.samples.forEach((sample, frame) => {
    stereoSamples[frame * 2] = sample;
    stereoSamples[frame * 2 + 1] = sample;
  });
  return {
    sampleRateHz: resampled.sampleRateHz,
    channelCount: 2,
    samples: stereoSamples,
  };
}

export function fadeAudioClip(
  clip: AudioClip,
  fadeDurationMs = 5,
): AudioClip {
  if (!Number.isFinite(fadeDurationMs) || fadeDurationMs < 0) {
    throw new RangeError("fade duration must be a non-negative number");
  }
  if (!Number.isInteger(clip.sampleRateHz) || clip.sampleRateHz <= 0) {
    throw new RangeError("sample rate must be a positive integer");
  }
  const channelCount = getChannelCount(clip);
  if (fadeDurationMs === 0 || clip.samples.length === 0) {
    return clip;
  }

  const frameCount = clip.samples.length / channelCount;
  const fadeFrames = Math.max(
    1,
    Math.round((clip.sampleRateHz * fadeDurationMs) / 1000),
  );
  const samples = clip.samples.slice();
  for (let frame = 0; frame < frameCount; frame += 1) {
    const fadeIn = Math.min(1, frame / fadeFrames);
    const fadeOut = Math.min(1, (frameCount - frame - 1) / fadeFrames);
    const gain = Math.min(fadeIn, fadeOut);
    for (let channel = 0; channel < channelCount; channel += 1) {
      const sampleIndex = frame * channelCount + channel;
      const sample = samples[sampleIndex];
      if (sample === undefined) {
        throw new Error("audio sample index is out of range");
      }
      samples[sampleIndex] = gain === 0 ? 0 : sample * gain;
    }
  }
  return withChannelCount(clip.sampleRateHz, channelCount, samples);
}

export function encodeWavMono16(clip: AudioClip): Buffer {
  if (!Number.isInteger(clip.sampleRateHz) || clip.sampleRateHz <= 0) {
    throw new RangeError("sample rate must be a positive integer");
  }
  if (getChannelCount(clip) !== 1) {
    throw new RangeError("WAV must be mono 16-bit PCM");
  }
  if (clip.samples.some((sample) => !Number.isFinite(sample))) {
    throw new RangeError("audio samples must be finite");
  }

  const dataBytes = clip.samples.length * PCM_BYTES_PER_SAMPLE;
  const wav = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(clip.sampleRateHz, 24);
  wav.writeUInt32LE(clip.sampleRateHz * PCM_BYTES_PER_SAMPLE, 28);
  wav.writeUInt16LE(PCM_BYTES_PER_SAMPLE, 32);
  wav.writeUInt16LE(PCM_BIT_DEPTH, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataBytes, 40);

  clip.samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    const pcm = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    wav.writeInt16LE(pcm, WAV_HEADER_BYTES + index * PCM_BYTES_PER_SAMPLE);
  });
  return wav;
}

export function decodeWavMono16(wav: Buffer): AudioClip {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("invalid RIFF/WAVE file");
  }

  let sampleRateHz: number | undefined;
  let dataOffset: number | undefined;
  let dataBytes: number | undefined;
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const chunkId = wav.toString("ascii", offset, offset + 4);
    const chunkBytes = wav.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkBytes;
    if (chunkEnd > wav.length) {
      throw new Error("truncated WAV chunk");
    }

    if (chunkId === "fmt ") {
      if (chunkBytes < 16) {
        throw new Error("invalid WAV format chunk");
      }
      const encoding = wav.readUInt16LE(chunkStart);
      const channels = wav.readUInt16LE(chunkStart + 2);
      sampleRateHz = wav.readUInt32LE(chunkStart + 4);
      const bitDepth = wav.readUInt16LE(chunkStart + 14);
      if (encoding !== 1 || channels !== 1 || bitDepth !== PCM_BIT_DEPTH) {
        throw new Error("WAV must be mono 16-bit PCM");
      }
    } else if (chunkId === "data" && dataOffset === undefined) {
      dataOffset = chunkStart;
      dataBytes = chunkBytes;
    }

    offset = chunkEnd + (chunkBytes % 2);
  }

  if (
    sampleRateHz === undefined ||
    sampleRateHz <= 0 ||
    dataOffset === undefined ||
    dataBytes === undefined ||
    dataBytes % PCM_BYTES_PER_SAMPLE !== 0
  ) {
    throw new Error("WAV is missing valid mono PCM data");
  }
  const samples = new Float32Array(dataBytes / PCM_BYTES_PER_SAMPLE);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = wav.readInt16LE(dataOffset + index * PCM_BYTES_PER_SAMPLE) / 32768;
  }
  return { sampleRateHz, samples };
}

function resampleAudioClip(clip: AudioClip, targetSampleRateHz: number): AudioClip {
  if (!Number.isInteger(clip.sampleRateHz) || clip.sampleRateHz <= 0) {
    throw new RangeError("sample rate must be a positive integer");
  }
  const channelCount = getChannelCount(clip);
  if (clip.sampleRateHz === targetSampleRateHz) {
    return clip;
  }

  const sourceFrameCount = clip.samples.length / channelCount;
  const targetFrameCount = Math.round(
    (sourceFrameCount * targetSampleRateHz) / clip.sampleRateHz,
  );
  const samples = new Float32Array(targetFrameCount * channelCount);
  for (let targetFrame = 0; targetFrame < targetFrameCount; targetFrame += 1) {
    const sourcePosition = (targetFrame * clip.sampleRateHz) / targetSampleRateHz;
    const firstSourceFrame = Math.min(Math.floor(sourcePosition), sourceFrameCount - 1);
    const secondSourceFrame = Math.min(firstSourceFrame + 1, sourceFrameCount - 1);
    const fraction = sourcePosition - firstSourceFrame;
    for (let channel = 0; channel < channelCount; channel += 1) {
      const firstSample = clip.samples[firstSourceFrame * channelCount + channel] ?? 0;
      const secondSample = clip.samples[secondSourceFrame * channelCount + channel] ?? 0;
      samples[targetFrame * channelCount + channel] =
        firstSample + (secondSample - firstSample) * fraction;
    }
  }
  return withChannelCount(targetSampleRateHz, channelCount, samples);
}

function getChannelCount(clip: AudioClip): 1 | 2 {
  const channelCount = clip.channelCount ?? 1;
  if (
    (channelCount !== 1 && channelCount !== 2) ||
    clip.samples.length % channelCount !== 0
  ) {
    throw new RangeError("audio clip samples must contain complete mono or stereo frames");
  }
  return channelCount;
}

function withChannelCount(
  sampleRateHz: number,
  channelCount: 1 | 2,
  samples: Float32Array,
): AudioClip {
  return channelCount === 1
    ? { sampleRateHz, samples }
    : { sampleRateHz, channelCount, samples };
}
