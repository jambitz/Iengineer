import {
  Modality,
  type FunctionCall,
  type FunctionDeclaration,
  type FunctionResponse,
  type LiveConnectParameters,
  type LiveSendRealtimeInputParameters,
  type LiveSendToolResponseParameters,
  type LiveServerMessage,
} from "@google/genai";
import { getEngineerSystemInstruction } from "./prompt";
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
  sendRealtimeInput(params: LiveSendRealtimeInputParameters): void;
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
  | "activity-start-sent"
  | "activity-end-sent"
  | "input-transcript"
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
        systemInstruction: options.systemInstruction ?? getEngineerSystemInstruction(),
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

export interface LiveEngineerSessionOptions {
  connect: LiveEngineerConnect;
  model: string;
  voiceName: string;
  tools: readonly RaceTool[];
  systemInstruction?: string;
  timeoutMs?: number;
  maxToolRounds?: number;
  now?: () => number;
  onAudioChunk?: (chunk: LiveAudioChunk) => void;
  onInterrupted?: () => void;
  onTiming?: (event: LiveEngineerTimingEvent) => void;
}

export interface LiveEngineerTurnResult {
  inputTranscript: string;
  transcript: string;
  interrupted: boolean;
  toolRounds: number;
}

interface ActiveLiveTurn {
  turnId: string;
  inputTranscript: string;
  transcript: string;
  toolRounds: number;
  awaitingPostToolResponse: boolean;
  firstAudioRecorded: boolean;
  cancelledToolIds: Set<string>;
  timer: NodeJS.Timeout | undefined;
  /** When the audio received so far will have finished playing. */
  audioEndsAtMs: number;
  settled: boolean;
  resolve: (result: LiveEngineerTurnResult) => void;
  reject: (error: Error) => void;
}

/**
 * Persistent Gemini Live WebSocket session for push-to-talk turns.
 * Reuses one connection across turns and reconnects after goAway or close.
 */
export class LiveEngineerSession {
  private readonly timeoutMs: number;
  private readonly maxToolRounds: number;
  private readonly now: () => number;
  private readonly toolsByName: ReadonlyMap<string, RaceTool>;
  private readonly functionDeclarations: FunctionDeclaration[];
  private session: LiveEngineerSessionHandle | undefined;
  private needsReconnect = false;
  private activeTurn: ActiveLiveTurn | undefined;
  private closed = false;
  private currentTurnId = "live-idle";

  constructor(private readonly options: LiveEngineerSessionOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxToolRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new RangeError("timeoutMs must be a positive integer");
    }
    if (!Number.isSafeInteger(this.maxToolRounds) || this.maxToolRounds < 0) {
      throw new RangeError("maxToolRounds must be a nonnegative integer");
    }
    this.now = options.now ?? (() => performance.now());
    this.toolsByName = new Map(options.tools.map((tool) => [tool.name, tool]));
    this.functionDeclarations = buildLiveTools(options.tools);
  }

  async connect(): Promise<void> {
    if (this.closed) {
      throw new LiveEngineerError("Live engineer session is closed");
    }
    if (this.session !== undefined && !this.needsReconnect) {
      return;
    }
    if (this.session !== undefined) {
      const stale = this.session;
      this.session = undefined;
      stale.close();
    }
    this.needsReconnect = false;
    this.session = await this.options.connect({
      model: this.options.model,
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: { disabled: true },
        },
        systemInstruction: this.options.systemInstruction ?? getEngineerSystemInstruction(),
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: this.options.voiceName } },
        },
        ...(this.functionDeclarations.length === 0
          ? {}
          : { tools: [{ functionDeclarations: this.functionDeclarations }] }),
      },
      callbacks: {
        onmessage: (message) => this.handleMessage(message),
        onerror: (event) => {
          this.needsReconnect = true;
          this.failActiveTurn(new LiveEngineerError(`Live engineer error: ${event.message}`));
        },
        onclose: (event) => {
          this.session = undefined;
          this.needsReconnect = true;
          if (!this.closed) {
            this.failActiveTurn(
              new LiveEngineerError(
                `Live engineer closed early (${event.code}): ${event.reason}`,
              ),
            );
          }
        },
      },
    });
    this.emitTiming(this.currentTurnId, "session-connected");
  }

  /** True while a driver question or an announcement is in progress. */
  get isBusy(): boolean {
    return this.activeTurn !== undefined && !this.activeTurn.settled;
  }

  private async beginTurn(turnId: string): Promise<LiveEngineerSessionHandle> {
    if (this.isBusy) {
      this.interruptActiveTurn();
    }
    this.currentTurnId = turnId;
    await this.connect();
    const session = this.session;
    if (session === undefined) {
      throw new LiveEngineerError("Live engineer session failed to connect");
    }
    this.activeTurn = {
      turnId,
      inputTranscript: "",
      transcript: "",
      toolRounds: 0,
      awaitingPostToolResponse: false,
      firstAudioRecorded: false,
      cancelledToolIds: new Set(),
      timer: undefined,
      audioEndsAtMs: 0,
      settled: false,
      resolve: () => undefined,
      reject: () => undefined,
    };
    return session;
  }

  async startActivity(turnId: string): Promise<void> {
    const session = await this.beginTurn(turnId);
    session.sendRealtimeInput({ activityStart: {} });
    this.emitTiming(turnId, "activity-start-sent");
  }

  /** A turn the engineer starts on its own, from text instead of the microphone. */
  async announce(turnId: string, text: string): Promise<LiveEngineerTurnResult> {
    const session = await this.beginTurn(turnId);
    const turn = this.activeTurn!;
    return new Promise<LiveEngineerTurnResult>((resolve, reject) => {
      turn.resolve = resolve;
      turn.reject = reject;
      this.armSilenceTimeout(turn);
      session.sendRealtimeInput({ text });
    });
  }

  sendAudioChunk(pcm16Mono16k: Buffer): void {
    const turn = this.activeTurn;
    if (turn === undefined || turn.settled || pcm16Mono16k.length === 0) return;
    if (this.session === undefined) {
      throw new LiveEngineerError("Live engineer session is not connected");
    }
    this.session.sendRealtimeInput({
      audio: {
        data: pcm16Mono16k.toString("base64"),
        mimeType: "audio/pcm;rate=16000",
      },
    });
  }

  endActivity(): Promise<LiveEngineerTurnResult> {
    const turn = this.activeTurn;
    if (turn === undefined || turn.settled) {
      return Promise.resolve({
        inputTranscript: "",
        transcript: "",
        interrupted: false,
        toolRounds: 0,
      });
    }
    const session = this.session;
    if (session === undefined) {
      const error = new LiveEngineerError("Live engineer session disconnected before release");
      this.failActiveTurn(error);
      return Promise.reject(error);
    }
    return new Promise<LiveEngineerTurnResult>((resolve, reject) => {
      turn.resolve = resolve;
      turn.reject = reject;
      this.armSilenceTimeout(turn);
      session.sendRealtimeInput({ activityEnd: {} });
      this.emitTiming(turn.turnId, "activity-end-sent");
    });
  }

  /**
   * The timeout limits silence, not answer length: every server message restarts
   * it, and audio still to be heard is added because `turnComplete` waits for it.
   */
  private armSilenceTimeout(turn: ActiveLiveTurn): void {
    clearTimeout(turn.timer);
    const unheardMs = Math.max(0, turn.audioEndsAtMs - this.now());
    turn.timer = setTimeout(() => {
      this.failActiveTurn(
        new LiveEngineerTimeoutError(`Live engineer timed out after ${this.timeoutMs} ms`),
      );
    }, this.timeoutMs + unheardMs);
  }

  interruptActiveTurn(): void {
    const turn = this.activeTurn;
    if (turn === undefined || turn.settled) return;
    turn.settled = true;
    clearTimeout(turn.timer);
    this.activeTurn = undefined;
    this.options.onInterrupted?.();
    turn.resolve({
      inputTranscript: turn.inputTranscript.trim(),
      transcript: turn.transcript.trim(),
      interrupted: true,
      toolRounds: turn.toolRounds,
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.activeTurn !== undefined && !this.activeTurn.settled) {
      this.interruptActiveTurn();
    }
    const session = this.session;
    this.session = undefined;
    session?.close();
  }

  private handleMessage(message: LiveServerMessage): void {
    if (message.goAway !== undefined) {
      this.needsReconnect = true;
    }
    const turn = this.activeTurn;
    if (turn === undefined || turn.settled) return;

    const cancelledIds = message.toolCallCancellation?.ids;
    if (cancelledIds !== undefined) {
      for (const id of cancelledIds) {
        turn.cancelledToolIds.add(id);
      }
    }

    const functionCalls = message.toolCall?.functionCalls;
    if (functionCalls !== undefined && functionCalls.length > 0) {
      const activeCalls = functionCalls.filter(
        (call) => call.id === undefined || !turn.cancelledToolIds.has(call.id),
      );
      if (activeCalls.length > 0) {
        turn.toolRounds += 1;
        if (turn.toolRounds > this.maxToolRounds) {
          this.failActiveTurn(
            new LiveEngineerError(
              `Live engineer exceeded maximum tool rounds (${this.maxToolRounds})`,
            ),
          );
          return;
        }
        const functionResponses: FunctionResponse[] = [];
        for (const call of activeCalls) {
          const toolName = call.name ?? "unknown";
          this.emitTiming(turn.turnId, "tool-call-start", toolName);
          functionResponses.push(executeToolCall(call, this.toolsByName));
          this.emitTiming(turn.turnId, "tool-call-end", toolName);
        }
        if (typeof this.session?.sendToolResponse !== "function") {
          this.failActiveTurn(
            new LiveEngineerError("Live session does not support sendToolResponse"),
          );
          return;
        }
        this.session.sendToolResponse({ functionResponses });
        turn.awaitingPostToolResponse = true;
      }
    }

    const content = message.serverContent;
    if (content?.interrupted === true) {
      this.options.onInterrupted?.();
    }
    if (content?.inputTranscription?.text !== undefined) {
      if (content.inputTranscription.text.length > 0 && turn.inputTranscript.length === 0) {
        this.emitTiming(turn.turnId, "input-transcript");
      }
      turn.inputTranscript += content.inputTranscription.text;
    }
    for (const part of content?.modelTurn?.parts ?? []) {
      if (turn.settled) return;
      const data = part.inlineData?.data;
      if (data === undefined) continue;
      try {
        const chunk = decodePcmChunk(data, part.inlineData?.mimeType);
        if (chunk.samples.length === 0) continue;
        turn.awaitingPostToolResponse = false;
        turn.audioEndsAtMs =
          Math.max(turn.audioEndsAtMs, this.now()) +
          (chunk.samples.length / chunk.sampleRateHz) * 1000;
        if (!turn.firstAudioRecorded) {
          turn.firstAudioRecorded = true;
          this.emitTiming(turn.turnId, "first-audio-chunk");
        }
        this.options.onAudioChunk?.(chunk);
      } catch (error: unknown) {
        this.failActiveTurn(
          error instanceof LiveEngineerError
            ? error
            : new LiveEngineerError(String(error), { cause: error }),
        );
        return;
      }
    }
    if (content?.outputTranscription?.text !== undefined) {
      if (content.outputTranscription.text.length > 0) {
        turn.awaitingPostToolResponse = false;
      }
      turn.transcript += content.outputTranscription.text;
    }
    // Only after `endActivity`, which is what starts the timeout.
    if (turn.timer !== undefined && content?.turnComplete !== true) this.armSilenceTimeout(turn);
    if (content?.turnComplete === true && !turn.awaitingPostToolResponse) {
      turn.settled = true;
      clearTimeout(turn.timer);
      this.activeTurn = undefined;
      this.emitTiming(turn.turnId, "turn-complete");
      turn.resolve({
        inputTranscript: turn.inputTranscript.trim(),
        transcript: turn.transcript.trim(),
        interrupted: false,
        toolRounds: turn.toolRounds,
      });
    }
  }

  private failActiveTurn(error: Error): void {
    const turn = this.activeTurn;
    if (turn === undefined || turn.settled) return;
    turn.settled = true;
    clearTimeout(turn.timer);
    this.activeTurn = undefined;
    turn.reject(error);
  }

  private emitTiming(
    turnId: string,
    stage: LiveEngineerTimingStage,
    toolName?: string,
  ): void {
    this.options.onTiming?.({
      turnId,
      stage,
      timestampMs: this.now(),
      ...(toolName === undefined ? {} : { toolName }),
    });
  }
}
