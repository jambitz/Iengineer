import { resolve } from "node:path";
import { KokoroTTS } from "kokoro-js";
import { generateVoiceAssets } from "../voice-generator";

const MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

const tts = await KokoroTTS.from_pretrained(MODEL_ID, {
  dtype: "q8",
  device: "cpu",
});
const outputDirectory = resolve(process.cwd(), "assets", "voice");
await generateVoiceAssets(tts, outputDirectory);
console.log(`Generated voice WAVs in ${outputDirectory}`);
