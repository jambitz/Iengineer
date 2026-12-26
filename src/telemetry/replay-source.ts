import { readFile } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import {
  FORMAT_VERSION,
  recordingRecordSchema,
  type Frame,
  type RecordingRecord,
  type SessionInfo,
  type SourceStatus,
  type TelemetrySource,
} from "../contracts";
import { buildSession } from "./build-session";
import { consoleLogger, type Logger } from "./log";

export type ReplaySpeed = number | "max";

export interface ReplaySourceOptions {
  path: string;
  /** Default 1x. `"max"` replays as fast as possible. */
  speed?: ReplaySpeed;
  log?: Logger;
  /** Injectable for tests; defaults to a setTimeout-based sleep. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Replays a gzipped JSON Lines recording. A truncated tail (crash mid-write) is
 * tolerated: complete lines replay and unparseable ones are skipped with a
 * warning.
 */
export class ReplaySource implements TelemetrySource {
  private readonly log: Logger;
  private readonly speed: ReplaySpeed;
  private readonly sleep: (ms: number) => Promise<void>;

  private readonly frameCbs: ((frame: Frame) => void)[] = [];
  private readonly sessionCbs: ((session: SessionInfo) => void)[] = [];
  private readonly statusCbs: ((status: SourceStatus) => void)[] = [];
  private stopped = false;

  constructor(private readonly options: ReplaySourceOptions) {
    this.log = options.log ?? consoleLogger;
    this.speed = options.speed ?? 1;
    this.sleep = options.sleep ?? defaultSleep;
  }

  async start(): Promise<void> {
    this.emitStatus({ state: "connecting" });
    const { text, truncated } = await readGunzipTolerant(this.options.path);
    if (truncated) {
      this.log.warn("recording appears truncated, replaying complete records only", {
        path: this.options.path,
      });
    }

    const records = this.parseRecords(text);
    this.emitStatus({ state: "live" });

    let previousSessionTime: number | null = null;
    for (const record of records) {
      if (this.stopped) {
        break;
      }
      if (record.type === "header") {
        if (record.formatVersion !== FORMAT_VERSION) {
          this.log.warn("recording formatVersion differs from build", {
            file: record.formatVersion,
            build: FORMAT_VERSION,
          });
        }
      } else if (record.type === "session") {
        this.emitSession(this.restoreSessionMetadata(record.session));
      } else {
        const { frame } = record;
        if (this.speed !== "max" && previousSessionTime !== null) {
          const deltaSeconds = frame.sessionTimeSeconds - previousSessionTime;
          if (deltaSeconds > 0) {
            await this.sleep((deltaSeconds * 1000) / this.speed);
          }
        }
        previousSessionTime = frame.sessionTimeSeconds;
        this.emitFrame(frame);
        if (this.speed === "max") {
          await Promise.resolve();
        }
      }
    }

    this.emitStatus({ state: "stopped" });
  }

  async stop(): Promise<void> {
    this.stopped = true;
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

  private parseRecords(text: string): RecordingRecord[] {
    const records: RecordingRecord[] = [];
    for (const raw of text.split("\n")) {
      const line = raw.trim();
      if (line === "") {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        this.log.warn("skipping unparseable recording line", { preview: line.slice(0, 80) });
        continue;
      }
      const result = recordingRecordSchema.safeParse(parsed);
      if (!result.success) {
        this.log.warn("skipping recording line that failed validation", {
          preview: line.slice(0, 80),
        });
        continue;
      }
      records.push(result.data);
    }
    return records;
  }

  private restoreSessionMetadata(session: SessionInfo): SessionInfo {
    const needsHydration =
      session.driverCarIdx === null ||
      session.driverCarIdx === undefined ||
      session.sessions === undefined ||
      session.sessions.length === 0 ||
      session.drivers === undefined ||
      session.drivers.length === 0 ||
      session.drivers.some((driver) => driver.carNumber === null || driver.carNumber === undefined);
    if (!needsHydration) {
      return session;
    }

    let rawData: unknown;
    try {
      rawData = JSON.parse(session.raw);
    } catch (error: unknown) {
      this.log.warn("could not restore session metadata from recording", {
        reason: error instanceof Error ? error.message : String(error),
      });
      return session;
    }
    const restored = buildSession(rawData);
    const restoredDrivers = new Map(
      (restored.drivers ?? []).map((driver) => [driver.carIdx, driver] as const),
    );
    const drivers =
      session.drivers !== undefined && session.drivers.length > 0
        ? session.drivers.map((driver) => ({
            ...driver,
            carNumber:
              driver.carNumber ?? restoredDrivers.get(driver.carIdx)?.carNumber ?? null,
          }))
        : restored.drivers;

    return {
      ...session,
      driverCarIdx: session.driverCarIdx ?? restored.driverCarIdx,
      sessions:
        session.sessions !== undefined && session.sessions.length > 0
          ? session.sessions
          : restored.sessions,
      drivers,
    };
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

async function readGunzipTolerant(
  path: string,
): Promise<{ text: string; truncated: boolean }> {
  const buffer = await readFile(path);
  return new Promise((resolve) => {
    const gunzip = createGunzip();
    const chunks: Buffer[] = [];
    let truncated = false;
    let settled = false;

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve({ text: Buffer.concat(chunks).toString("utf8"), truncated });
    };

    gunzip.on("data", (chunk: Buffer) => chunks.push(chunk));
    gunzip.on("end", finish);
    gunzip.on("close", finish);
    gunzip.on("error", () => {
      truncated = true;
      finish();
    });
    gunzip.end(buffer);
  });
}
