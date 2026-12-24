import type { Frame, SessionInfo, SourceStatus, TelemetrySource } from "@iengineer/contracts";

/**
 * In-memory source for tests. Emits synchronously so callers can flood a
 * consumer and exercise drop handling deterministically.
 */
export class FakeSource implements TelemetrySource {
  started = false;

  private readonly frameCbs: ((frame: Frame) => void)[] = [];
  private readonly sessionCbs: ((session: SessionInfo) => void)[] = [];
  private readonly statusCbs: ((status: SourceStatus) => void)[] = [];

  async start(): Promise<void> {
    this.started = true;
    this.emitStatus({ state: "live" });
  }

  async stop(): Promise<void> {
    this.started = false;
    this.emitStatus({ state: "stopped" });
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

  emitFrame(frame: Frame): void {
    for (const cb of this.frameCbs) {
      cb(frame);
    }
  }

  emitSession(session: SessionInfo): void {
    for (const cb of this.sessionCbs) {
      cb(session);
    }
  }

  emitStatus(status: SourceStatus): void {
    for (const cb of this.statusCbs) {
      cb(status);
    }
  }
}
