import {
  Modality,
  type FunctionCall,
  type FunctionDeclaration,
  type FunctionResponse,
  type LiveConnectParameters,
  type LiveSendToolResponseParameters,
} from "@google/genai";
import { ENGINEER_SYSTEM_INSTRUCTION } from "./prompt";
import type { RaceTool } from "./tools";

export class LiveEngineerError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LiveEngineerError";
  }
}

export class LiveEngineerTimeoutError extends LiveEngineerError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LiveEngineerTimeoutError";
  }
}

export interface LiveEngineerSessionHandle {
  sendRealtimeInput(params: { text: string }): void;
  sendToolResponse?(params: LiveSendToolResponseParameters): void;
  close(): void;
}

export type LiveEngineerConnect = (
  params: LiveConnectParameters,
) => Promise<LiveEngineerSessionHandle>;

export interface LiveAudioChunk {
  sampleRateHz: number;
  samples: Float32Array;
}

export type LiveEngineerTimingStage =
  | "session-connected"
  | "question-sent"
  | "tool-call-start"
  | "tool-call-end"
  | "first-audio-chunk"
  | "output-write-start"
  | "turn-complete";

export interface LiveEngineerTimingEvent {
  turnId: string;
  stage: LiveEngineerTimingStage;
  timestampMs: number;
  toolName?: string;
}

export interface RunLiveQuestionOptions {
  question: string;
  connect: LiveEngineerConnect;
  model: string;
  voiceName: string;
  tools: readonly RaceTool[];
  systemInstruction?: string;
  timeoutMs?: number;
  maxToolRounds?: number;
  turnId?: string;
  signal?: AbortSignal;
  now?: () => number;
  onAudioChunk?: (chunk: LiveAudioChunk) => void;
  onInterrupted?: () => void;
  onTiming?: (event: LiveEngineerTimingEvent) => void;
}

export interface LiveEngineerResult {
  transcript: string;
  interrupted: boolean;
  toolRounds: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_TOOL_ROUNDS = 3;
const DEFAULT_PCM_SAMPLE_RATE_HZ = 24_000;

export function buildLiveTools(
  tools: readonly RaceTool[],
): FunctionDeclaration[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parametersJsonSchema: tool.parametersJsonSchema,
  }));
}

function decodePcmChunk(data: string, mimeType: string | undefined): LiveAudioChunk {
  const rateMatch = /^audio\/pcm(?:;.*rate=(\d+))?/.exec(mimeType ?? "");
  if (rateMatch === null) {
    throw new LiveEngineerError(`Unexpected audio type ${mimeType}`);
  }
  const sampleRateHz = Number(rateMatch[1] ?? DEFAULT_PCM_SAMPLE_RATE_HZ);
  if (!Number.isInteger(sampleRateHz) || sampleRateHz <= 0) {
    throw new LiveEngineerError(`Invalid PCM sample rate in ${mimeType}`);
  }
  const pcm = Buffer.from(data, "base64");
  const sampleCount = Math.floor(pcm.length / 2);
  const samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    samples[index] = pcm.readInt16LE(index * 2) / 32768;
  }
  return { sampleRateHz, samples };
}

function toRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return { status: "ok", value };
}

function executeToolCall(
  call: FunctionCall,
  toolsByName: ReadonlyMap<string, RaceTool>,
): FunctionResponse {
  const name = call.name ?? "";
  const tool = toolsByName.get(name);
  if (tool === undefined) {
    return {
      ...(call.id === undefined ? {} : { id: call.id }),
      name,
      response: { status: "unknown", reason: `unknown tool: ${name}` },
    };
  }
  try {
    const parsedInput = tool.inputSchema.parse(call.args ?? {});
    const output = tool.execute(parsedInput);
    return {
      ...(call.id === undefined ? {} : { id: call.id }),
      name,
      response: toRecord(output),
    };
  } catch (error: unknown) {
    return {
      ...(call.id === undefined ? {} : { id: call.id }),
      name,
      response: {
        status: "unknown",
        reason: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

export async function runLiveQuestion(
  options: RunLiveQuestionOptions,
): Promise<LiveEngineerResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxToolRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError("timeoutMs must be a positive integer");
  }
  if (!Number.isSafeInteger(maxToolRounds) || maxToolRounds < 0) {
    throw new RangeError("maxToolRounds must be a nonnegative integer");
  }
  const question = options.question.trim();
  if (question.length === 0) {
    throw new RangeError("question must not be empty");
  }

  const now = options.now ?? (() => performance.now());
  const turnId = options.turnId ?? `live-${Math.round(now())}`;
  const emitTiming = (stage: LiveEngineerTimingStage, toolName?: string): void => {
    options.onTiming?.({
      turnId,
      stage,
      timestampMs: now(),
      ...(toolName === undefined ? {} : { toolName }),
    });
  };

  if (options.signal?.aborted) {
    options.onInterrupted?.();
    return { transcript: "", interrupted: true, toolRounds: 0 };
  }

  const toolsByName = new Map(options.tools.map((tool) => [tool.name, tool]));
  const cancelledToolIds = new Set<string>();
  let transcript = "";
  let toolRounds = 0;
  let awaitingPostToolResponse = false;
  let firstAudioRecorded = false;
  let settled = false;
  let interrupted = false;
  let session: LiveEngineerSessionHandle | undefined;
  let sessionClosed = false;

  const closeSession = (): void => {
    if (sessionClosed || session === undefined) return;
    sessionClosed = true;
    session.close();
  };

  let resolveDone!: () => void;
  let rejectDone!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  done.catch(() => undefined);

  const finish = (): void => {
    if (settled) return;
    settled = true;
    resolveDone();
  };
  const fail = (error: Error): void => {
    if (settled) return;
    settled = true;
    rejectDone(error);
  };
  const interrupt = (): void => {
    if (settled) return;
    interrupted = true;
    options.onInterrupted?.();
    closeSession();
    finish();
  };

  const onAbort = (): void => {
    interrupt();
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new LiveEngineerTimeoutError(`Live engineer timed out after ${timeoutMs} ms`));
    }, timeoutMs);
  });

  const functionDeclarations = buildLiveTools(options.tools);

  const run = async (): Promise<void> => {
    session = await options.connect({
      model: options.model,
      config: {
        responseModalities: [Modality.AUDIO],
        outputAudioTranscription: {},
        systemInstruction: options.systemInstruction ?? ENGINEER_SYSTEM_INSTRUCTION,
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: options.voiceName } },
        },
        ...(functionDeclarations.length === 0
          ? {}
          : { tools: [{ functionDeclarations }] }),
      },
      callbacks: {
        onmessage: (message) => {
          if (settled || interrupted) return;

          const cancelledIds = message.toolCallCancellation?.ids;
          if (cancelledIds !== undefined) {
            for (const id of cancelledIds) {
              cancelledToolIds.add(id);
            }
          }

          const functionCalls = message.toolCall?.functionCalls;
          if (functionCalls !== undefined && functionCalls.length > 0) {
            const activeCalls = functionCalls.filter(
              (call) => call.id === undefined || !cancelledToolIds.has(call.id),
            );
            if (activeCalls.length > 0) {
              toolRounds += 1;
              if (toolRounds > maxToolRounds) {
                fail(
                  new LiveEngineerError(
                    `Live engineer exceeded maximum tool rounds (${maxToolRounds})`,
                  ),
                );
                return;
              }
              const functionResponses: FunctionResponse[] = [];
              for (const call of activeCalls) {
                const toolName = call.name ?? "unknown";
                emitTiming("tool-call-start", toolName);
                functionResponses.push(executeToolCall(call, toolsByName));
                emitTiming("tool-call-end", toolName);
              }
              if (typeof session?.sendToolResponse !== "function") {
                fail(new LiveEngineerError("Live session does not support sendToolResponse"));
                return;
              }
              session.sendToolResponse({ functionResponses });
              awaitingPostToolResponse = true;
            }
          }

          const content = message.serverContent;
          if (content?.interrupted === true) {
            options.onInterrupted?.();
          }
          for (const part of content?.modelTurn?.parts ?? []) {
            if (settled || interrupted) return;
            const data = part.inlineData?.data;
            if (data === undefined) continue;
            try {
              const chunk = decodePcmChunk(data, part.inlineData?.mimeType);
              if (chunk.samples.length === 0) continue;
              awaitingPostToolResponse = false;
              if (!firstAudioRecorded) {
                firstAudioRecorded = true;
                emitTiming("first-audio-chunk");
              }
              options.onAudioChunk?.(chunk);
            } catch (error: unknown) {
              fail(
                error instanceof LiveEngineerError
                  ? error
                  : new LiveEngineerError(String(error), { cause: error }),
              );
              return;
            }
          }
          if (content?.outputTranscription?.text !== undefined) {
            if (content.outputTranscription.text.length > 0) {
              awaitingPostToolResponse = false;
            }
            transcript += content.outputTranscription.text;
          }
          if (content?.turnComplete === true && !awaitingPostToolResponse) {
            emitTiming("turn-complete");
            finish();
          }
        },
        onerror: (event) => {
          fail(new LiveEngineerError(`Live engineer error: ${event.message}`));
        },
        onclose: (event) => {
          fail(
            new LiveEngineerError(
              `Live engineer closed early (${event.code}): ${event.reason}`,
            ),
          );
        },
      },
    });
    if (settled || interrupted) {
      closeSession();
      return;
    }
    emitTiming("session-connected");
    session.sendRealtimeInput({ text: question });
    emitTiming("question-sent");
    await done;
  };

  try {
    await Promise.race([run(), timeout]);
  } catch (error: unknown) {
    if (error instanceof LiveEngineerError) {
      throw error;
    }
    throw new LiveEngineerError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
    closeSession();
  }

  return {
    transcript: transcript.trim(),
    interrupted,
    toolRounds,
  };
}
