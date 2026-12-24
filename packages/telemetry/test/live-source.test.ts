import { Worker } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import type { Frame, SourceStatus } from "@iengineer/contracts";
import { LiveSource } from "../src/live-source";
import { silentLogger } from "../src/log";
import { makeFrame } from "./helpers";

const sampleFrame = makeFrame(0);

/** A real worker thread that posts a fixed script, so we can test wiring. */
function scriptedWorker(messages: unknown[]): Worker {
  const script = `
    const { parentPort } = require('worker_threads');
    const messages = ${JSON.stringify(messages)};
    for (const message of messages) parentPort.postMessage(message);
    parentPort.on('message', (message) => {
      if (message && message.type === 'stop') process.exit(0);
    });
  `;
  return new Worker(script, { eval: true });
}

describe("LiveSource", () => {
  it("resolves once live and forwards frames and sessions", async () => {
    const source = new LiveSource({
      log: silentLogger,
      workerFactory: () =>
        scriptedWorker([
          { type: "status", status: { state: "connecting" } },
          { type: "status", status: { state: "live" } },
          { type: "session", session: { raw: '{"TrackName":"test"}' } },
          { type: "frame", frame: sampleFrame },
        ]),
    });

    const frames: Frame[] = [];
    const sessions: string[] = [];
    source.onFrame((frame) => frames.push(frame));
    source.onSession((session) => sessions.push(session.raw));

    await source.start();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(frames).toEqual([sampleFrame]);
    expect(sessions).toEqual(['{"TrackName":"test"}']);
    await source.stop();
  });

  it("rejects with the worker's reason and reports disconnected", async () => {
    const source = new LiveSource({
      log: silentLogger,
      workerFactory: () =>
        scriptedWorker([
          { type: "status", status: { state: "connecting" } },
          { type: "error", reason: "irsdk-node unavailable: cannot find module" },
        ]),
    });

    const statuses: SourceStatus[] = [];
    source.onStatus((status) => statuses.push(status));

    await expect(source.start()).rejects.toThrow(/irsdk-node/);
    expect(statuses).toContainEqual({
      state: "disconnected",
      reason: "irsdk-node unavailable: cannot find module",
    });
    await source.stop();
  });

  it("stops cooperatively by asking the worker and waiting for it to exit", async () => {
    const worker = scriptedWorker([
      { type: "status", status: { state: "connecting" } },
      { type: "status", status: { state: "live" } },
    ]);
    const terminate = vi.spyOn(worker, "terminate");
    let exited = false;
    worker.once("exit", () => {
      exited = true;
    });
    const source = new LiveSource({ log: silentLogger, workerFactory: () => worker });

    await source.start();
    await source.stop();

    expect(terminate).not.toHaveBeenCalled();
    expect(exited).toBe(true);
  });
});

describe("LiveSource - acceptance criterion 3 (usable without iRacing)", () => {
  it.skipIf(process.platform === "win32")(
    "loads the real worker and announces a status without crashing (no sim required)",
    async () => {
      const source = new LiveSource({ log: silentLogger });
      const statuses: SourceStatus[] = [];
      source.onStatus((status) => statuses.push(status));

      // Not awaited: on non-Windows the SDK is a mock that keeps polling for
      // data, so `start()` may stay pending. We only assert the real worker
      // loads (bootstrap + module) and reports a status, then shut it down.
      source.start().catch(() => undefined);
      await vi.waitFor(
        () => {
          expect(statuses.some((status) => status.state === "connecting")).toBe(true);
        },
        { timeout: 10000 },
      );

      await source.stop();
    },
    20000,
  );
});
