import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { generateVoiceAssets } from "../voice-generator";
import { generateLiveClip } from "../live-voice-generator";
import { VOICE_PHRASES } from "../phrases";
import { generateVerifiedVoices } from "../verified-voices";

const { values } = parseArgs({
  options: {
    provider: { type: "string", default: "gemini-live" },
    limit: { type: "string" },
    only: { type: "string" },
    "delay-ms": { type: "string", default: "4000" },
  },
});

if (values.provider === "kokoro") {
  const { KokoroTTS } = await import("kokoro-js");
  const tts = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
    dtype: "q8",
    device: "cpu",
  });
  const directory = resolve("assets", "voice");
  await generateVoiceAssets(tts, directory);
  console.log(`Generated voice WAVs in ${directory}`);
} else if (values.provider === "gemini-live") {
  try {
    process.loadEnvFile(".env");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("GEMINI_API_KEY is required (put it in .env)");
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  const delayMs = Number(values["delay-ms"]);
  if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
    throw new Error("--limit must be a positive integer");
  }
  if (!(Number.isInteger(delayMs) && delayMs >= 0)) throw new Error("--delay-ms must be 0 or more");

  const { GoogleGenAI } = await import("@google/genai");
  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.IENGINEER_LIVE_MODEL?.trim() || "gemini-3.8-live";
  const voiceName = process.env.IENGINEER_VOICE?.trim() || "Kore";
  // Staged apart from assets/voice so the current clips survive until approved.
  const directory = resolve("assets", "voice-gemini");
  const only = values.only?.split(",").map((id) => id.trim());
  const unknown = only?.filter((id) => !VOICE_PHRASES.some((phrase) => phrase.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`Unknown phrase ids: ${unknown.join(", ")}`);
  const phrases = only === undefined ? VOICE_PHRASES : VOICE_PHRASES.filter(({ id }) => only.includes(id));
  const result = await generateVerifiedVoices({
    directory,
    phrases,
    model,
    voiceName,
    generate: (text) =>
      generateLiveClip((params) => ai.live.connect(params), text, { model, voiceName }),
    ...(limit === undefined ? {} : { limit }),
    delayMs,
    log: (message) => console.log(message),
  });
  const ready = result.accepted.length + result.cached.length;
  console.log(`${ready}/${phrases.length} clips verified in ${directory}`);
  if (result.rejected.length > 0) {
    console.log(`Not verified (listen in ${directory}/review): ${result.rejected.join(", ")}`);
  }
  if (result.stoppedByQuota) console.log("Run the same command later to resume.");
  if (result.stoppedByQuota || result.rejected.length > 0) process.exitCode = 1;
} else {
  throw new Error("--provider must be gemini-live or kokoro");
}
