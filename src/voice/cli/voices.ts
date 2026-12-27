import { resolve } from "node:path";
import { KokoroTTS } from "kokoro-js";
import { generateVoiceAssets } from "../voice-generator";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

function readRadioIntensity(): number {
  const configured = process.env.IENGINEER_RADIO_INTENSITY;
  const intensity = configured === undefined ? 1 : Number(configured);
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
    throw new RangeError("IENGINEER_RADIO_INTENSITY must be between 0 and 1");
  }
  return intensity;
}

const tts = await KokoroTTS.from_pretrained(MODEL_ID, {
  dtype: "q8",
  device: "cpu",
});
const outputDirectory = resolve(process.cwd(), "assets", "voice");
await generateVoiceAssets(tts, outputDirectory, readRadioIntensity());
console.log(`Generated voice WAVs in ${outputDirectory}`);
