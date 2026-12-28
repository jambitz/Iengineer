import {
  GoogleGenAI,
  Modality,
  type LiveConnectParameters,
  type LiveSendRealtimeInputParameters,
  type LiveSendToolResponseParameters,
} from "@google/genai";

export interface LiveSessionHandle {
  sendRealtimeInput(params: LiveSendRealtimeInputParameters): void;
  sendToolResponse?(params: LiveSendToolResponseParameters): void;
  close(): void;
}

export type LiveConnect = (params: LiveConnectParameters) => Promise<LiveSessionHandle>;

export interface LiveClipOptions {
  model: string;
  voiceName: string;
  timeoutMs?: number;
}

export interface LiveClip {
  audio: Float32Array;
  sampling_rate: number;
  transcript: string;
}

const SYSTEM_INSTRUCTION = [
  "You record clips for a motorsport spotter radio.",
  "Say exactly the words the user sends, once, in English with japanese accent using english japanese common errors",
  "Add nothing, answer nothing and do not acknowledge.",
  "Deliver them firm, quick and clear.",
].join(" ");

/** Live is not served on the SDK's default `v1` (the handshake returns 404). */
export function createLiveConnect(apiKey: string, baseUrl?: string): LiveConnect {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { apiVersion: "v1beta", ...(baseUrl === undefined ? {} : { baseUrl }) },
  });
  return (params) => ai.live.connect(params);
}

/** One session per phrase, so earlier phrases cannot leak into the next one. */
export async function generateLiveClip(
  connect: LiveConnect,
  text: string,
  options: LiveClipOptions,
): Promise<LiveClip> {
  const chunks: Buffer[] = [];
  let transcript = "";
  let sampleRateHz: number | undefined;
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // The rejection is observed below; this covers a close during connect().
  done.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Live timed out for "${text}"`)), options.timeoutMs ?? 20_000);
  });
  let session: LiveSessionHandle | undefined;

  const run = async (): Promise<void> => {
    session = await connect({
      model: options.model,
      config: {
        responseModalities: [Modality.AUDIO],
        outputAudioTranscription: {},
        systemInstruction: SYSTEM_INSTRUCTION,
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voiceName } } },
      },
      callbacks: {
        onmessage: (message) => {
          const content = message.serverContent;
          for (const part of content?.modelTurn?.parts ?? []) {
            const data = part.inlineData?.data;
            if (data === undefined) continue;
            const rate = /^audio\/pcm(?:;.*rate=(\d+))?/.exec(part.inlineData?.mimeType ?? "");
            if (rate === null) {
              fail(new Error(`Unexpected audio type ${part.inlineData?.mimeType}`));
              return;
            }
            sampleRateHz = Number(rate[1] ?? 24_000);
            chunks.push(Buffer.from(data, "base64"));
          }
          transcript += content?.outputTranscription?.text ?? "";
          if (content?.turnComplete === true) finish();
        },
        onerror: (event) => fail(new Error(`Live error: ${event.message}`)),
        onclose: (event) => fail(new Error(`Live closed (${event.code}): ${event.reason}`)),
      },
    });
    session.sendRealtimeInput({ text });
    await done;
  };

  try {
    await Promise.race([run(), timeout]);
  } finally {
    clearTimeout(timer);
    session?.close();
  }

  const pcm = Buffer.concat(chunks);
  if (sampleRateHz === undefined || pcm.length < 2) {
    throw new Error(`Live returned no audio for "${text}"`);
  }
  const audio = new Float32Array(Math.floor(pcm.length / 2));
  for (let index = 0; index < audio.length; index += 1) {
    audio[index] = pcm.readInt16LE(index * 2) / 32768;
  }
  return { audio, sampling_rate: sampleRateHz, transcript: transcript.trim() };
}
