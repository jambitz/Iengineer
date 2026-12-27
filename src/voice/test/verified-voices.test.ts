import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveServerMessage } from "@google/genai";
import { decodeWavMono16 } from "../audio-assets";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createLiveConnect, generateLiveClip, type LiveClip, type LiveConnect } from "../live-voice-generator";
import { generateVerifiedVoices, normalizeSpoken, trimSilence } from "../verified-voices";
import { loadVoiceAssets } from "../voice-assets";
import { VOICE_PHRASES } from "../phrases";

const phrases = [
  { id: "car-left", text: "Car left" },
  { id: "clear", text: "Clear" },
];
const clip = (transcript: string): LiveClip => ({
  audio: Float32Array.from([0.5, -0.5, 0.5]),
  sampling_rate: 24_000,
  transcript,
});

describe("normalizeSpoken", () => {
  it("accepts punctuation, digits and British spelling", () => {
    expect(normalizeSpoken("Car left!")).toBe(normalizeSpoken("Car left"));
    expect(normalizeSpoken("20.")).toBe("twenty");
    expect(normalizeSpoken("Chequered flag")).toBe("checkered flag");
  });

  it("rejects added words", () => {
    expect(normalizeSpoken("Copy, car left")).not.toBe(normalizeSpoken("Car left"));
  });
});

describe("trimSilence", () => {
  it("trims the edges and keeps a 20 ms margin", () => {
    const samples = new Float32Array(1000);
    samples[500] = 0.5;
    expect(trimSilence(samples, 1000)).toHaveLength(41);
    expect(trimSilence(new Float32Array(10), 1000)).toHaveLength(0);
  });
});

describe("generateVerifiedVoices", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "iengineer-live-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  const run = (generate: (text: string) => Promise<LiveClip>, extra = {}) =>
    generateVerifiedVoices({ directory, phrases, model: "m", voiceName: "Kore", generate, ...extra });

  it("caches verified clips and does not request them again", async () => {
    const generate = vi.fn(async (text: string) => clip(text));
    await run(generate);
    const second = await run(generate);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(second.cached).toEqual(["car-left", "clear"]);
  });

  it("retries a wrong or missing transcription, then lists it for review", async () => {
    const generate = vi.fn(async (text: string) => clip(text === "Clear" ? "" : text));
    const result = await run(generate);
    expect(result).toMatchObject({ accepted: ["car-left"], rejected: ["clear"] });
    expect(generate).toHaveBeenCalledTimes(4);
    await expect(readFile(join(directory, "clear.wav"))).rejects.toThrow();
    const review = await readFile(join(directory, "review", "clear.wav"));
    expect(decodeWavMono16(review).samples.length).toBeGreaterThan(0);
  });

  it("stops on quota errors and resumes later", async () => {
    const first = await run(async (text) => {
      if (text === "Clear") throw new Error("Live closed (1011): quota exceeded");
      return clip(text);
    });
    expect(first).toMatchObject({ accepted: ["car-left"], stoppedByQuota: true });
    const second = await run(async (text) => clip(text));
    expect(second).toMatchObject({ cached: ["car-left"], accepted: ["clear"] });
  });

  it("aborts instead of burning quota when every attempt errors", async () => {
    const generate = vi.fn(async (): Promise<LiveClip> => {
      throw new Error("model not found");
    });
    await expect(run(generate)).rejects.toThrow("model not found");
    expect(generate).toHaveBeenCalledTimes(3);
  });

  it("honours the limit and regenerates when the voice changes", async () => {
    const generate = vi.fn(async (text: string) => clip(text));
    await run(generate, { limit: 1 });
    expect(generate).toHaveBeenCalledTimes(1);
    await run(generate, { voiceName: "Puck", limit: 1 });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("produces a folder the spotter can load", async () => {
    await generateVerifiedVoices({
      directory, phrases: VOICE_PHRASES, model: "m", voiceName: "Kore",
      generate: async (text) => clip(text),
    });
    const clips = await loadVoiceAssets(directory);
    expect(clips.has("car-left")).toBe(true);
  });
});

describe("generateLiveClip", () => {
  const options = { model: "m", voiceName: "Kore" };

  it("collects PCM audio and the transcription until the turn completes", async () => {
    const close = vi.fn();
    const connect: LiveConnect = async (params) => ({
      close,
      sendRealtimeInput: () => {
        const data = Buffer.from(Int16Array.from([16384, -16384]).buffer).toString("base64");
        params.callbacks.onmessage({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data, mimeType: "audio/pcm;rate=24000" } }] },
            outputTranscription: { text: "Car left." },
          },
        } as LiveServerMessage);
        params.callbacks.onmessage({ serverContent: { turnComplete: true } } as LiveServerMessage);
      },
    });
    const result = await generateLiveClip(connect, "Car left", options);
    expect([...result.audio]).toEqual([0.5, -0.5]);
    expect(result).toMatchObject({ sampling_rate: 24_000, transcript: "Car left." });
    expect(close).toHaveBeenCalled();
  });

  it("fails with the close reason if the session ends early", async () => {
    const connect: LiveConnect = async (params) => ({
      close: () => undefined,
      sendRealtimeInput: () =>
        params.callbacks.onclose?.({ code: 1011, reason: "quota" } as Parameters<
          NonNullable<typeof params.callbacks.onclose>
        >[0]),
    });
    await expect(generateLiveClip(connect, "Clear", options)).rejects.toThrow("quota");
  });
});

describe("createLiveConnect", () => {
  it("opens the v1beta Live endpoint", async () => {
    let requestedUrl = "";
    const server = createServer();
    server.on("upgrade", (request, socket) => {
      requestedUrl = request.url ?? "";
      socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const connect = createLiveConnect("fake-key", `http://127.0.0.1:${port}`);
    await expect(
      connect({ model: "m", callbacks: { onmessage: () => undefined } }),
    ).rejects.toThrow();
    server.close();
    expect(requestedUrl).toContain("generativelanguage.v1beta.GenerativeService");
  });
});
