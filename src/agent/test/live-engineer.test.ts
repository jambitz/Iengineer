import type {
  LiveConnectParameters,
  LiveSendToolResponseParameters,
  LiveServerMessage,
} from "@google/genai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  LiveEngineerError,
  LiveEngineerTimeoutError,
  runLiveQuestion,
  type LiveEngineerConnect,
  type LiveEngineerTimingEvent,
} from "../live-engineer";
import type { RaceTool } from "../tools";

function pcmBase64(samples: number[]): string {
  return Buffer.from(Int16Array.from(samples).buffer).toString("base64");
}

function makeTool(
  name: string,
  result: Record<string, unknown>,
  spy?: (input: unknown) => void,
): RaceTool {
  return {
    name,
    description: `${name} description`,
    inputSchema: z.object({}).strict(),
    parametersJsonSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: z.unknown(),
    execute(input: unknown) {
      spy?.(input);
      return result;
    },
  };
}

function createFakeLiveConnect(
  onPrompt: (
    params: LiveConnectParameters,
    sentToolResponses: LiveSendToolResponseParameters[],
  ) => void,
) {
  const sentToolResponses: LiveSendToolResponseParameters[] = [];
  const close = vi.fn();
  const sendRealtimeInput = vi.fn();
  let capturedParams: LiveConnectParameters | undefined;
  const connect: LiveEngineerConnect = async (params) => {
    capturedParams = params;
    return {
      close,
      sendRealtimeInput: (input) => {
        sendRealtimeInput(input);
        onPrompt(params, sentToolResponses);
      },
      sendToolResponse: (response) => {
        sentToolResponses.push(response);
      },
    };
  };
  return {
    connect,
    close,
    sendRealtimeInput,
    sentToolResponses,
    getParams: () => capturedParams,
  };
}

describe("runLiveQuestion", () => {
  it("executes tool calls, streams PCM chunks before turnComplete, and records timing stages", async () => {
    const gapSpy = vi.fn();
    const timings: LiveEngineerTimingEvent[] = [];
    const chunksReceivedAtTime: number[] = [];
    let turnCompleted = false;
    let chunkReceivedBeforeComplete = false;
    const fake = createFakeLiveConnect((params) => {
      params.callbacks.onmessage({
        toolCall: {
          functionCalls: [{ id: "call-1", name: "get_gaps", args: {} }],
        },
      } as LiveServerMessage);
      params.callbacks.onmessage({
        serverContent: {
          modelTurn: {
            parts: [{ inlineData: { data: pcmBase64([16384, -16384]), mimeType: "audio/pcm;rate=24000" } }],
          },
          outputTranscription: { text: "Gap ahead is " },
        },
      } as LiveServerMessage);
      params.callbacks.onmessage({
        serverContent: {
          outputTranscription: { text: "1.2 seconds." },
          turnComplete: true,
        },
      } as LiveServerMessage);
      turnCompleted = true;
    });

    let tick = 0;
    const result = await runLiveQuestion({
      question: "What is the gap?",
      connect: fake.connect,
      model: "gemini-3.8-live",
      voiceName: "Kore",
      tools: [makeTool("get_gaps", { ahead: { status: "ok", value: 1.2 } }, gapSpy)],
      timeoutMs: 2000,
      now: () => (tick += 10),
      onTiming: (event) => timings.push(event),
      onAudioChunk: (chunk) => {
        chunkReceivedBeforeComplete = !turnCompleted;
        chunksReceivedAtTime.push(chunk.samples.length);
      },
    });

    expect(fake.getParams()?.config?.responseModalities).toEqual(["AUDIO"]);
    expect(fake.getParams()?.config?.tools).toHaveLength(1);
    expect(gapSpy).toHaveBeenCalledWith({});
    expect(fake.sentToolResponses).toEqual([
      {
        functionResponses: [
          {
            id: "call-1",
            name: "get_gaps",
            response: { ahead: { status: "ok", value: 1.2 } },
          },
        ],
      },
    ]);
    expect(chunkReceivedBeforeComplete).toBe(true);
    expect(chunksReceivedAtTime).toEqual([2]);
    expect(result.transcript).toBe("Gap ahead is 1.2 seconds.");
    expect(result.interrupted).toBe(false);
    expect(result.toolRounds).toBe(1);
    expect(fake.close).toHaveBeenCalledTimes(1);
    const stages = timings.map((event) => event.stage);
    expect(stages).toContain("session-connected");
    expect(stages).toContain("question-sent");
    expect(stages).toContain("tool-call-start");
    expect(stages).toContain("tool-call-end");
    expect(stages).toContain("first-audio-chunk");
    expect(stages).toContain("turn-complete");
    expect(new Set(timings.map((event) => event.turnId)).size).toBe(1);
  });

  it("returns unknown for unknown tools or invalid inputs without throwing", async () => {
    const fake = createFakeLiveConnect((params) => {
      params.callbacks.onmessage({
        toolCall: {
          functionCalls: [
            { id: "c1", name: "missing_tool", args: {} },
            { id: "c2", name: "get_gaps", args: { unexpected: true } },
          ],
        },
      } as LiveServerMessage);
      params.callbacks.onmessage({
        serverContent: { outputTranscription: { text: "Unknown." }, turnComplete: true },
      } as LiveServerMessage);
    });

    await runLiveQuestion({
      question: "Test",
      connect: fake.connect,
      model: "m",
      voiceName: "Kore",
      tools: [makeTool("get_gaps", { ok: true })],
      timeoutMs: 1000,
    });

    expect(fake.sentToolResponses).toEqual([
      {
        functionResponses: [
          {
            id: "c1",
            name: "missing_tool",
            response: { status: "unknown", reason: "unknown tool: missing_tool" },
          },
          {
            id: "c2",
            name: "get_gaps",
            response: expect.objectContaining({ status: "unknown" }),
          },
        ],
      },
    ]);
  });

  it("skips cancelled tool call IDs", async () => {
    const spy = vi.fn();
    const fake = createFakeLiveConnect((params) => {
      params.callbacks.onmessage({
        toolCallCancellation: { ids: ["cancel-me"] },
      } as LiveServerMessage);
      params.callbacks.onmessage({
        toolCall: {
          functionCalls: [
            { id: "cancel-me", name: "get_gaps", args: {} },
            { id: "keep-me", name: "get_gaps", args: {} },
          ],
        },
      } as LiveServerMessage);
      params.callbacks.onmessage({
        serverContent: { outputTranscription: { text: "Done." }, turnComplete: true },
      } as LiveServerMessage);
    });

    await runLiveQuestion({
      question: "Test",
      connect: fake.connect,
      model: "m",
      voiceName: "Kore",
      tools: [makeTool("get_gaps", { status: "ok" }, spy)],
      timeoutMs: 1000,
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(fake.sentToolResponses).toEqual([
      {
        functionResponses: [
          { id: "keep-me", name: "get_gaps", response: { status: "ok" } },
        ],
      },
    ]);
  });

  it("fails with LiveEngineerError when tool rounds exceed maxToolRounds", async () => {
    const fake = createFakeLiveConnect((params) => {
      for (let round = 1; round <= 4; round += 1) {
        params.callbacks.onmessage({
          toolCall: { functionCalls: [{ id: `r${round}`, name: "get_gaps", args: {} }] },
        } as LiveServerMessage);
      }
    });

    await expect(
      runLiveQuestion({
        question: "Loop",
        connect: fake.connect,
        model: "m",
        voiceName: "Kore",
        tools: [makeTool("get_gaps", { status: "ok" })],
        maxToolRounds: 3,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(LiveEngineerError);
    expect(fake.close).toHaveBeenCalledTimes(1);
  });

  it("times out with LiveEngineerTimeoutError and closes the session", async () => {
    const fake = createFakeLiveConnect(() => {
      // Never completes.
    });

    await expect(
      runLiveQuestion({
        question: "Slow?",
        connect: fake.connect,
        model: "m",
        voiceName: "Kore",
        tools: [],
        timeoutMs: 30,
      }),
    ).rejects.toThrow(LiveEngineerTimeoutError);
    expect(fake.close).toHaveBeenCalledTimes(1);
  });

  it("waits for the post-tool answer when turnComplete arrives with or right after toolCall", async () => {
    const receivedChunks: number[] = [];
    const fake = createFakeLiveConnect((params) => {
      // Simulate Gemini Live sending generationComplete + turnComplete to close
      // the pre-tool turn before processing sendToolResponse.
      params.callbacks.onmessage({
        toolCall: {
          functionCalls: [{ id: "call-1", name: "get_gaps", args: {} }],
        },
      } as LiveServerMessage);
      params.callbacks.onmessage({
        serverContent: { generationComplete: true },
      } as LiveServerMessage);
      params.callbacks.onmessage({
        serverContent: { turnComplete: true },
      } as LiveServerMessage);
      setTimeout(() => {
        params.callbacks.onmessage({
          serverContent: {
            modelTurn: {
              parts: [{ inlineData: { data: pcmBase64([1000, -1000]), mimeType: "audio/pcm;rate=24000" } }],
            },
            outputTranscription: { text: "Gap ahead is 1.2 seconds." },
          },
        } as LiveServerMessage);
        params.callbacks.onmessage({
          serverContent: { turnComplete: true },
        } as LiveServerMessage);
      }, 10);
    });

    const result = await runLiveQuestion({
      question: "What is the gap ahead?",
      connect: fake.connect,
      model: "gemini-3.8-live",
      voiceName: "Kore",
      tools: [makeTool("get_gaps", { ahead: { status: "ok", value: 1.2 } })],
      timeoutMs: 1000,
      onAudioChunk: (chunk) => receivedChunks.push(chunk.samples.length),
    });

    expect(receivedChunks).toEqual([2]);
    expect(result.transcript).toBe("Gap ahead is 1.2 seconds.");
    expect(result.toolRounds).toBe(1);
    expect(fake.sentToolResponses).toHaveLength(1);
  });

  it("stops forwarding chunks and closes the session on AbortSignal interruption", async () => {
    const controller = new AbortController();
    const receivedChunks: number[] = [];
    const onInterrupted = vi.fn();
    const fake = createFakeLiveConnect((params) => {
      params.callbacks.onmessage({
        serverContent: {
          modelTurn: {
            parts: [{ inlineData: { data: pcmBase64([1000, 2000]), mimeType: "audio/pcm;rate=24000" } }],
          },
        },
      } as LiveServerMessage);
      controller.abort(new Error("car-left"));
      params.callbacks.onmessage({
        serverContent: {
          modelTurn: {
            parts: [{ inlineData: { data: pcmBase64([3000, 4000]), mimeType: "audio/pcm;rate=24000" } }],
          },
        },
      } as LiveServerMessage);
    });

    const result = await runLiveQuestion({
      question: "Tell me everything",
      connect: fake.connect,
      model: "m",
      voiceName: "Kore",
      tools: [],
      timeoutMs: 1000,
      signal: controller.signal,
      onAudioChunk: (chunk) => receivedChunks.push(chunk.samples.length),
      onInterrupted,
    });

    expect(result.interrupted).toBe(true);
    expect(receivedChunks).toEqual([2]);
    expect(onInterrupted).toHaveBeenCalledTimes(1);
    expect(fake.close).toHaveBeenCalledTimes(1);
  });
});
