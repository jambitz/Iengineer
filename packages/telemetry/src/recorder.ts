import { once } from "node:events";
import { createWriteStream, type WriteStream } from "node:fs";
import { constants as zlibConstants, createGzip, type Gzip } from "node:zlib";
import {
  FORMAT_VERSION,
  type Frame,
  type FrameRecord,
  type HeaderRecord,
  type RecordingRecord,
  type SessionInfo,
  type SessionRecord,
  type TelemetrySource,
} from "@iengineer/contracts";
import { BoundedQueue } from "./frame-queue";
import { consoleLogger, type Logger } from "./log";

interface QueueItem {
  record: FrameRecord | SessionRecord;
  droppable: boolean;
}

export interface RecorderOptions {
  path: string;
  /** Frames buffered before the oldest frame is dropped. Default 600 (~10s at 60Hz). */
  maxQueueSize?: number;
  /** Flush the gzip stream every N written frames so a crash leaves a readable file. */
  flushEveryFrames?: number;
  log?: Logger;
}

export interface RecorderStats {
  framesWritten: number;
  framesDropped: number;
  dropRatio: number;
  recordsWritten: number;
}

/**
 * Writes a source to gzipped JSON Lines. The frame-hot path only enqueues; a
 * separate async drain writes to disk, so recording never stalls reading.
 * When the writer falls behind, the oldest frame is dropped and counted.
 */
export class Recorder {
  private readonly log: Logger;
  private readonly capacity: number;
  private readonly flushEveryFrames: number;

  private gzip: Gzip | undefined;
  private out: WriteStream | undefined;
  private queue: BoundedQueue<QueueItem> | undefined;
  private drainPromise: Promise<void> | undefined;
  private wakeDrain: (() => void) | null = null;
  private stopping = false;
  private started = false;

  private framesWritten = 0;
  private framesDropped = 0;
  private recordsWritten = 0;

  constructor(
    private readonly source: TelemetrySource,
    private readonly options: RecorderOptions,
  ) {
    this.log = options.log ?? consoleLogger;
    this.capacity = options.maxQueueSize ?? 600;
    this.flushEveryFrames = options.flushEveryFrames ?? 60;
  }

  async start(): Promise<void> {
    if (this.started) {
      return;
    }

    const gzip = createGzip();
    const out = createWriteStream(this.options.path);
    this.gzip = gzip;
    this.out = out;
    gzip.pipe(out);

    const header: HeaderRecord = {
      type: "header",
      formatVersion: FORMAT_VERSION,
      recordedAtIso: new Date().toISOString(),
    };
    await this.writeLine(header);

    this.queue = new BoundedQueue<QueueItem>(
      this.capacity,
      (item) => item.droppable,
      () => {
        this.framesDropped += 1;
        this.log.warn("recorder dropped a frame, consumer is behind", {
          dropped: this.framesDropped,
        });
      },
    );

    this.source.onFrame((frame) => this.handleFrame(frame));
    this.source.onSession((session) => this.handleSession(session));

    this.drainPromise = this.drainLoop();
    this.started = true;
    await this.source.start();
  }

  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.stopping = true;
    this.wakeDrain?.();
    this.wakeDrain = null;

    await this.source.stop();
    await this.drainPromise;
    this.flush();
    await this.closeStreams();
    this.started = false;
  }

  getStats(): RecorderStats {
    const total = this.framesWritten + this.framesDropped;
    return {
      framesWritten: this.framesWritten,
      framesDropped: this.framesDropped,
      dropRatio: total === 0 ? 0 : this.framesDropped / total,
      recordsWritten: this.recordsWritten,
    };
  }

  private handleFrame(frame: Frame): void {
    if (this.stopping) {
      return;
    }
    this.enqueue({ record: { type: "frame", frame }, droppable: true });
  }

  private handleSession(session: SessionInfo): void {
    if (this.stopping) {
      return;
    }
    this.enqueue({ record: { type: "session", session }, droppable: false });
  }

  private enqueue(item: QueueItem): void {
    this.queue?.push(item);
    this.wakeDrain?.();
    this.wakeDrain = null;
  }

  private async drainLoop(): Promise<void> {
    while (!this.stopping || (this.queue?.size ?? 0) > 0) {
      const item = this.queue?.shift();
      if (item === undefined) {
        if (this.stopping) {
          break;
        }
        await new Promise<void>((resolve) => {
          this.wakeDrain = resolve;
        });
        continue;
      }

      await this.writeLine(item.record);
      if (item.record.type === "frame") {
        this.framesWritten += 1;
        if (this.framesWritten % this.flushEveryFrames === 0) {
          this.flush();
        }
      }
    }
  }

  private async writeLine(record: RecordingRecord): Promise<void> {
    const gzip = this.gzip;
    if (!gzip) {
      return;
    }
    const line = `${JSON.stringify(record)}\n`;
    if (!gzip.write(line)) {
      await once(gzip, "drain");
    }
    this.recordsWritten += 1;
  }

  private flush(): void {
    this.gzip?.flush(zlibConstants.Z_SYNC_FLUSH);
  }

  private async closeStreams(): Promise<void> {
    const gzip = this.gzip;
    const out = this.out;
    this.gzip = undefined;
    this.out = undefined;
    if (!gzip || !out) {
      return;
    }

    await new Promise<void>((resolve, reject) => {
      gzip.once("error", reject);
      gzip.end(() => resolve());
    });

    await new Promise<void>((resolve, reject) => {
      if (out.writableFinished) {
        resolve();
        return;
      }
      out.once("finish", () => resolve());
      out.once("error", reject);
    });
  }
}
