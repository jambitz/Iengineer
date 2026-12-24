import { Worker } from "node:worker_threads";
import type { Frame, SessionInfo, SourceStatus, TelemetrySource } from "@iengineer/contracts";
import { consoleLogger, type Logger } from "./log";

type WorkerMessage =
  | { type: "status"; status: SourceStatus }
  | { type: "session"; session: SessionInfo }
  | { type: "frame"; frame: Frame }
  | { type: "error"; reason: string }
  | { type: "stopped" };

export interface LiveSourceOptions {
  log?: Logger;
  /** Injectable for tests; defaults to spawning the real worker. */
  workerFactory?: () => Worker;
}

/**
 * Live telemetry source. All SDK reads happen in a worker thread; this class
 * only wires messages to callbacks. On a machine without irsdk-node (e.g. macOS)
 * `start()` rejects with a clear message instead of crashing.
 *
 * UNVERIFIED ON WINDOWS: the irsdk-node call sequence in `live-worker.ts` has
 * been checked against irsdk-node@4.4.0's type definitions and README, but has
 * not yet been run against a live sim.
 */
export class LiveSource implements TelemetrySource {
  private readonly log: Logger;
  private worker: Worker | undefined;
  private exited: Promise<void> | undefined;

  private readonly frameCbs: ((frame: Frame) => void)[] = [];
  private readonly sessionCbs: ((session: SessionInfo) => void)[] = [];
  private readonly statusCbs: ((status: SourceStatus) => void)[] = [];

  constructor(private readonly options: LiveSourceOptions = {}) {
    this.log = options.log ?? consoleLogger;
  }

  start(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let worker: Worker;
      try {
        worker = this.options.workerFactory
          ? this.options.workerFactory()
          : new Worker(new URL("./live-worker-bootstrap.mjs", import.meta.url));
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }

      this.worker = worker;
      this.exited = new Promise<void>((resolve) => {
        worker.once("exit", () => resolve());
      });
      let settled = false;
      const settleReject = (error: unknown): void => {
        if (settled) {
          return;
        }
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      worker.on("message", (message: WorkerMessage) => {
        switch (message.type) {
          case "status":
            this.emitStatus(message.status);
            if (!settled && message.status.state === "live") {
              settled = true;
              resolve();
            }
            break;
          case "session":
            this.emitSession(message.session);
            break;
          case "frame":
            this.emitFrame(message.frame);
            break;
          case "error":
            this.emitStatus({ state: "disconnected", reason: message.reason });
            settleReject(new Error(message.reason));
            break;
          case "stopped":
            this.emitStatus({ state: "stopped" });
            break;
        }
      });

      worker.on("error", (error) => {
        this.log.error("live telemetry worker failed", error);
        this.emitStatus({ state: "disconnected", reason: error.message });
        settleReject(error);
      });

      worker.on("exit", () => {
        this.emitStatus({ state: "stopped" });
      });
    });
  }

  async stop(): Promise<void> {
    const worker = this.worker;
    const exited = this.exited;
    this.worker = undefined;
    this.exited = undefined;
    if (!worker || !exited) {
      return;
    }
    // Cooperative shutdown: ask the read loop to stop and wait for the worker to
    // exit on its own. `worker.terminate()` would interrupt the loop inside a
    // synchronous native SDK call and crash the process (napi_throw), so it is
    // never used on this path.
    worker.postMessage({ type: "stop" });
    await exited;
  }

  onFrame(cb: (frame: Frame) => void): void {
    this.frameCbs.push(cb);
  }

  onSession(cb: (session: SessionInfo) => void): void {
    this.sessionCbs.push(cb);
  }

  onStatus(cb: (status: SourceStatus) => void): void {
    this.statusCbs.push(cb);
  }

  private emitFrame(frame: Frame): void {
    for (const cb of this.frameCbs) {
      cb(frame);
    }
  }

  private emitSession(session: SessionInfo): void {
    for (const cb of this.sessionCbs) {
      cb(session);
    }
  }

  private emitStatus(status: SourceStatus): void {
    for (const cb of this.statusCbs) {
      cb(status);
    }
  }
}
