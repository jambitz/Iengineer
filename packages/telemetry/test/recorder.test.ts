import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Frame } from "@iengineer/contracts";
import { FakeSource } from "../src/fake-source";
import type { Logger as TelemetryLogger } from "../src/log";
import { Recorder } from "../src/recorder";
import { ReplaySource } from "../src/replay-source";
import { makeFrame } from "./helpers";

const tempDirs: string[] = [];

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "iengineer-"));
  tempDirs.push(dir);
  return join(dir, "recording.jsonl.gz");
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function recordingLogger(): TelemetryLogger & { warn: ReturnType<typeof vi.fn> } {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

async function replay(path: string): Promise<{ frames: Frame[] }> {
  const source = new ReplaySource({ path, speed: "max", log: recordingLogger() });
  const frames: Frame[] = [];
  source.onFrame((frame) => frames.push(frame));
  await source.start();
  return { frames };
}

describe("Recorder - acceptance criterion 2 (same frames, same order)", () => {
  it("records and replays identical frames in order", async () => {
    const path = await tempFile();
    const source = new FakeSource();
    const recorder = new Recorder(source, { path, log: recordingLogger() });

    await recorder.start();
    source.emitSession({ raw: '{"TrackName":"test"}' });
    const emitted = Array.from({ length: 25 }, (_unused, i) => makeFrame(i));
    for (const frame of emitted) {
      source.emitFrame(frame);
    }
    await recorder.stop();

    const { frames } = await replay(path);
    expect(frames).toEqual(emitted);
    expect(recorder.getStats().framesWritten).toBe(25);
  });

  it("preserves session and frame records in the order they were emitted", async () => {
    const path = await tempFile();
    const source = new FakeSource();
    const recorder = new Recorder(source, { path, log: recordingLogger() });

    await recorder.start();
    source.emitSession({ raw: "first" });
    source.emitFrame(makeFrame(0));
    source.emitSession({ raw: "second" });
    source.emitFrame(makeFrame(1));
    await recorder.stop();

    const replayedSessions: string[] = [];
    const replayedFrames: Frame[] = [];
    const replaySource = new ReplaySource({ path, speed: "max", log: recordingLogger() });
    const order: string[] = [];
    replaySource.onSession((s) => {
      replayedSessions.push(s.raw);
      order.push("session");
    });
    replaySource.onFrame((f) => {
      replayedFrames.push(f);
      order.push("frame");
    });
    await replaySource.start();

    expect(replayedSessions).toEqual(["first", "second"]);
    expect(replayedFrames).toEqual([makeFrame(0), makeFrame(1)]);
    expect(order).toEqual(["session", "frame", "session", "frame"]);
  });
});

describe("Recorder - acceptance criterion 1 (bounded drops, counted and logged)", () => {
  it("keeps the drop ratio at zero when the consumer keeps up", async () => {
    const path = await tempFile();
    const source = new FakeSource();
    const recorder = new Recorder(source, { path, log: recordingLogger() });

    await recorder.start();
    for (let i = 0; i < 30; i += 1) {
      source.emitFrame(makeFrame(i));
    }
    await recorder.stop();

    const stats = recorder.getStats();
    expect(stats.framesDropped).toBe(0);
    expect(stats.dropRatio).toBe(0);
    expect(stats.framesWritten).toBe(30);
  });

  it("drops the oldest frames when the consumer is behind and reports them", async () => {
    const path = await tempFile();
    const source = new FakeSource();
    const log = recordingLogger();
    const recorder = new Recorder(source, { path, maxQueueSize: 10, log });

    await recorder.start();
    // Synchronous flood: no microtask runs, so the drain cannot keep up.
    for (let i = 0; i < 100; i += 1) {
      source.emitFrame(makeFrame(i));
    }
    await recorder.stop();

    const stats = recorder.getStats();
    expect(stats.framesDropped).toBe(90);
    expect(stats.framesWritten).toBe(10);
    expect(stats.dropRatio).toBeCloseTo(0.9, 5);
    expect(log.warn).toHaveBeenCalled();
  });
});

describe("Recorder - acceptance criterion 4 (readable file after an interruption)", () => {
  it("leaves a readable file when the sim disconnects mid-recording", async () => {
    const path = await tempFile();
    const source = new FakeSource();
    const recorder = new Recorder(source, { path, log: recordingLogger() });

    await recorder.start();
    for (let i = 0; i < 10; i += 1) {
      source.emitFrame(makeFrame(i));
    }
    source.emitStatus({ state: "disconnected", reason: "sim closed" });
    await recorder.stop();

    const { frames } = await replay(path);
    expect(frames).toEqual(Array.from({ length: 10 }, (_unused, i) => makeFrame(i)));
  });
});

describe("Recorder - a stopped recording replays without warnings", () => {
  it("writes a complete gzip stream so replay reports no truncation", async () => {
    const path = await tempFile();
    const source = new FakeSource();
    const recorder = new Recorder(source, { path, log: recordingLogger() });

    await recorder.start();
    const emitted = Array.from({ length: 20 }, (_unused, i) => makeFrame(i));
    for (const frame of emitted) {
      source.emitFrame(frame);
    }
    await recorder.stop();

    const log = recordingLogger();
    const replaySource = new ReplaySource({ path, speed: "max", log });
    const frames: Frame[] = [];
    replaySource.onFrame((frame) => frames.push(frame));
    await replaySource.start();

    expect(frames).toEqual(emitted);
    expect(log.warn).not.toHaveBeenCalled();
  });
});
