import type {
  LiveConnectParameters,
  LiveSendRealtimeInputParameters,
  LiveSendToolResponseParameters,
  LiveServerMessage,
} from "@google/genai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  LiveEngineerSession,
  LiveEngineerTimeoutError,
  type LiveEngineerConnect,
} from "../live-engineer";
import type { RaceTool } from "../tools";

function pcmBase64(samples: number[]): string {
  return Buffer.from(Int16Array.from(samples).buffer).toString("base64");
}

function makeTool(name: string, response: Record<string, unknown>): RaceTool {
  return {
    name,
    description: `${name} description`,
    inputSchema: z.object({}).strict(),
    parametersJsonSchema: { type: "object", properties: {}, additionalProperties: false },
    outputSchema: z.unknown(),
    execute: () => response,
  };
}

function createFakePersistentConnect() {
  const sessions: Array<{
    params: LiveConnectParameters;
    inputs: LiveSendRealtimeInputParameters[];
    toolResponses: LiveSendToolResponseParameters[];
    close: ReturnType<typeof vi.fn>;
  }> = [];

  const connect: LiveEngineerConnect = async (params) => {
    const record = {
      params,
      inputs: [] as LiveSendRealtimeInputParameters[],
      toolResponses: [] as LiveSendToolResponseParameters[],
      close: vi.fn(),
    };
    sessions.push(record);
    return {
      sendRealtimeInput: (input) => {
        record.inputs.push(input);
      },
      sendToolResponse: (response) => {
        record.toolResponses.push(response);
      },
      close: record.close,
    };
  };

  return { connect, sessions };
}

describe("LiveEngineerSession", () => {
  it("reuses one persistent WebSocket across multiple PTT turns with manual activity signals and tool calls", async () => {
    const fake = createFakePersistentConnect();
    const receivedAudio: number[] = [];
    const session = new LiveEngineerSession({
      connect: fake.connect,
      model: "gemini-3.8-live",
      voiceName: "Kore",
      tools: [makeTool("get_gaps", { ahead: { status: "ok", value: 0.4 } })],
      timeoutMs: 1000,
      onAudioChunk: (chunk) => receivedAudio.push(chunk.samples.length),
    });

    await session.connect();
    expect(fake.sessions).toHaveLength(1);
    const active = fake.sessions[0]!;
    expect(active.params.config?.realtimeInputConfig?.automaticActivityDetection?.disabled).toBe(true);
    expect(active.params.config?.inputAudioTranscription).toEqual({});

    // Turn 1
    await session.startActivity("turn-1");
    session.sendAudioChunk(Buffer.alloc(320));
    const turn1Promise = session.endActivity();
    expect(active.inputs[0]).toEqual({ activityStart: {} });
    expect(active.inputs[1]).toEqual({
      audio: { data: Buffer.alloc(320).toString("base64"), mimeType: "audio/pcm;rate=16000" },
    });
    expect(active.inputs[2]).toEqual({ activityEnd: {} });

    active.params.callbacks.onmessage({
      toolCall: { functionCalls: [{ id: "t1", name: "get_gaps", args: {} }] },
    } as LiveServerMessage);
    active.params.callbacks.onmessage({
      serverContent: { generationComplete: true },
    } as LiveServerMessage);
    active.params.callbacks.onmessage({
      serverContent: { turnComplete: true },
    } as LiveServerMessage);
    active.params.callbacks.onmessage({
      serverContent: {
        inputTranscription: { text: "Gap ahead?" },
        modelTurn: {
          parts: [{ inlineData: { data: pcmBase64([1000, -1000]), mimeType: "audio/pcm;rate=24000" } }],
        },
        outputTranscription: { text: "0.4 seconds." },
      },
    } as LiveServerMessage);
    active.params.callbacks.onmessage({
      serverContent: { turnComplete: true },
    } as LiveServerMessage);

    const turn1 = await turn1Promise;
    expect(turn1).toEqual({
      inputTranscript: "Gap ahead?",
      transcript: "0.4 seconds.",
      interrupted: false,
      toolRounds: 1,
    });

    // Turn 2 on the same WebSocket
    await session.startActivity("turn-2");
    const turn2Promise = session.endActivity();
    active.params.callbacks.onmessage({
      serverContent: {
        inputTranscription: { text: "Still clear?" },
        outputTranscription: { text: "Yes." },
        turnComplete: true,
      },
    } as LiveServerMessage);
    const turn2 = await turn2Promise;
    expect(turn2).toEqual({
      inputTranscript: "Still clear?",
      transcript: "Yes.",
      interrupted: false,
      toolRounds: 0,
    });
    expect(fake.sessions).toHaveLength(1);
    expect(receivedAudio).toEqual([2]);

    session.close();
    expect(active.close).toHaveBeenCalledTimes(1);
  });

  it("reconnects cleanly after goAway", async () => {
    const fake = createFakePersistentConnect();
    const session = new LiveEngineerSession({
      connect: fake.connect,
      model: "gemini-3.8-live",
      voiceName: "Kore",
      tools: [],
      timeoutMs: 1000,
    });

    await session.connect();
    fake.sessions[0]!.params.callbacks.onmessage({ goAway: { timeLeft: "5s" } } as LiveServerMessage);
    await session.startActivity("turn-after-goaway");
    const active = fake.sessions[1]!;
    expect(fake.sessions).toHaveLength(2);
    const done = session.endActivity();
    active.params.callbacks.onmessage({
      serverContent: { outputTranscription: { text: "Ready." }, turnComplete: true },
    } as LiveServerMessage);
    expect((await done).transcript).toBe("Ready.");
    session.close();
  });

  it("interrupts an active turn without replaying and times out cleanly", async () => {
    const fake = createFakePersistentConnect();
    const onInterrupted = vi.fn();
    const session = new LiveEngineerSession({
      connect: fake.connect,
      model: "m",
      voiceName: "Kore",
      tools: [],
      timeoutMs: 30,
      onInterrupted,
    });

    await session.connect();
    await session.startActivity("turn-1");
    const turn1 = session.endActivity();
    session.interruptActiveTurn();
    expect((await turn1).interrupted).toBe(true);
    expect(onInterrupted).toHaveBeenCalledTimes(1);

    await session.startActivity("turn-2");
    await expect(session.endActivity()).rejects.toThrow(LiveEngineerTimeoutError);
    session.close();
  });

  it("does not cut a long answer, but still times out on silence", async () => {
    vi.useFakeTimers();
    try {
      const fake = createFakePersistentConnect();
      const session = new LiveEngineerSession({
        connect: fake.connect,
        model: "m",
        voiceName: "Kore",
        tools: [],
        timeoutMs: 1000,
      });
      await session.connect();
      const speak = (samples: number) =>
        fake.sessions[0]!.params.callbacks.onmessage({
          serverContent: {
            modelTurn: {
              parts: [
                { inlineData: { data: pcmBase64(new Array<number>(samples).fill(1)), mimeType: "audio/pcm;rate=1000" } },
              ],
            },
          },
        } as LiveServerMessage);

      await session.startActivity("long");
      const long = session.endActivity();
      // 5 s of audio delivered at once: turnComplete only arrives after it has played.
      speak(5000);
      await vi.advanceTimersByTimeAsync(5500);
      speak(100);
      await vi.advanceTimersByTimeAsync(900);
      fake.sessions[0]!.params.callbacks.onmessage({
        serverContent: { turnComplete: true },
      } as LiveServerMessage);
      expect((await long).interrupted).toBe(false);

      await session.startActivity("silent");
      const silent = expect(session.endActivity()).rejects.toThrow(LiveEngineerTimeoutError);
      speak(100);
      await vi.advanceTimersByTimeAsync(1200);
      await silent;
      session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("announces from a text turn without microphone activity", async () => {
    const fake = createFakePersistentConnect();
    const session = new LiveEngineerSession({
      connect: fake.connect,
      model: "m",
      voiceName: "Kore",
      tools: [],
      timeoutMs: 1000,
    });
    const announced = session.announce("event", "[RACE EVENT: finish]");
    await vi.waitFor(() => expect(session.isBusy).toBe(true));
    await Promise.resolve();
    fake.sessions[0]!.params.callbacks.onmessage({
      serverContent: { turnComplete: true },
    } as LiveServerMessage);
    await expect(announced).resolves.toMatchObject({ interrupted: false });
    expect(session.isBusy).toBe(false);
    session.close();
  });
});
