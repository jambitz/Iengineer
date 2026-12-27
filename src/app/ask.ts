import { existsSync } from "node:fs";
import { parseAskOptions } from "./ask-options";
import {
  AgentTimeoutError,
  runQuestion,
} from "../agent/agent";
import {
  GeminiProvider,
  LlmProviderError,
} from "../agent/gemini-provider";
import { readReplaySnapshot } from "../agent/replay-snapshot";
import { createRaceTools } from "../agent/tools";

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  if (existsSync(".env")) {
    process.loadEnvFile(".env");
  }
  const options = parseAskOptions(process.argv.slice(2));
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey === undefined || apiKey.trim().length === 0) {
    throw new Error("GEMINI_API_KEY is required; set it in .env or the environment");
  }

  const snapshot = await readReplaySnapshot({
    path: options.replayPath,
    atSeconds: options.atSeconds,
    ...(options.sessionNum === undefined
      ? {}
      : { sessionNum: options.sessionNum }),
  });
  const timeoutMs = readTimeoutMs(process.env.IENGINEER_LLM_TIMEOUT_MS);
  const provider = new GeminiProvider({
    apiKey,
    model: process.env.IENGINEER_GEMINI_MODEL?.trim() || DEFAULT_MODEL,
  });

  try {
    const answer = await runQuestion({
      question: options.question,
      provider,
      tools: createRaceTools(snapshot.engineState, snapshot.snapshotAgeMs),
      timeoutMs,
    });
    console.log(answer);
  } catch (error: unknown) {
    if (error instanceof AgentTimeoutError || error instanceof LlmProviderError) {
      console.log("Radio problem.");
      return;
    }
    throw error;
  }
}

function readTimeoutMs(value: string | undefined): number {
  if (value === undefined || value.trim().length === 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  const timeoutMs = Number(value);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("IENGINEER_LLM_TIMEOUT_MS must be a positive integer");
  }
  return timeoutMs;
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
