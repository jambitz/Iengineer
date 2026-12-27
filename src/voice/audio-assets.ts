export interface AudioClip {
  sampleRateHz: number;
  samples: Float32Array;
}

export const RADIO_OPEN_CLIP_ID = "radio-open";
export const RADIO_CLOSE_CLIP_ID = "radio-close";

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

  const silenceSamples = Math.round((first.sampleRateHz * silenceMs) / 1000);
  const sampleCount =
    clips.reduce((total, clip) => total + clip.samples.length, 0) +
    silenceSamples * Math.max(0, clips.length - 1);
  const samples = new Float32Array(sampleCount);
  let offset = 0;
  for (const clip of clips) {
    samples.set(clip.samples, offset);
    offset += clip.samples.length + silenceSamples;
  }
  return { sampleRateHz: first.sampleRateHz, samples };
}

export function encodeWavMono16(clip: AudioClip): Buffer {
  if (!Number.isInteger(clip.sampleRateHz) || clip.sampleRateHz <= 0) {
    throw new RangeError("sample rate must be a positive integer");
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
