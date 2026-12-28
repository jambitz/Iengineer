export interface PttInput {
  onPress(handler: () => void): void;
  onRelease(handler: () => void): void;
  close(): void;
}

export interface PttControllerOptions {
  minHoldMs?: number;
  silenceRmsThreshold?: number;
  now?: () => number;
  onInterrupt?: () => void;
  onActivityStart: () => void | Promise<void>;
  onAudioChunk: (pcm16Mono: Buffer) => void;
  onActivityEnd: () => void | Promise<void>;
  onShortPress?: () => void;
  onSilentCapture?: () => void;
}

const DEFAULT_MIN_HOLD_MS = 250;
const DEFAULT_SILENCE_RMS_THRESHOLD = 0.005;

function computeRms(chunks: readonly Buffer[]): number {
  let sumSquares = 0;
  let sampleCount = 0;
  for (const chunk of chunks) {
    const frames = Math.floor(chunk.length / 2);
    for (let i = 0; i < frames; i += 1) {
      const normalized = chunk.readInt16LE(i * 2) / 32768;
      sumSquares += normalized * normalized;
      sampleCount += 1;
    }
  }
  return sampleCount === 0 ? 0 : Math.sqrt(sumSquares / sampleCount);
}

/**
 * Pure push-to-talk state machine:
 * - Interrupts any active response immediately on press.
 * - Buffers audio for the first `minHoldMs` so short taps are ignored
 *   without clipping the opening syllable on real holds.
 * - Skips sending silent captures below `silenceRmsThreshold`.
 */
export class PttController {
  private readonly minHoldMs: number;
  private readonly silenceRmsThreshold: number;
  private readonly now: () => number;
  private holding = false;
  private confirmed = false;
  private pressAtMs = 0;
  private buffered: Buffer[] = [];
  private sumSquares = 0;
  private sampleCount = 0;

  constructor(private readonly options: PttControllerOptions) {
    this.minHoldMs = options.minHoldMs ?? DEFAULT_MIN_HOLD_MS;
    this.silenceRmsThreshold = options.silenceRmsThreshold ?? DEFAULT_SILENCE_RMS_THRESHOLD;
    this.now = options.now ?? (() => performance.now());
  }

  get isHolding(): boolean {
    return this.holding;
  }

  press(): void {
    this.options.onInterrupt?.();
    this.holding = true;
    this.confirmed = false;
    this.pressAtMs = this.now();
    this.buffered = [];
    this.sumSquares = 0;
    this.sampleCount = 0;
  }

  pushAudio(chunk: Buffer): void {
    if (!this.holding || chunk.length === 0) return;

    const copy = Buffer.from(chunk);
    if (!this.confirmed) {
      this.buffered.push(copy);
      const rms = computeRms(this.buffered);
      if (this.now() - this.pressAtMs >= this.minHoldMs && rms >= this.silenceRmsThreshold) {
        this.confirmed = true;
        void this.options.onActivityStart();
        for (const bufferedChunk of this.buffered) {
          this.accumulate(bufferedChunk);
          this.options.onAudioChunk(bufferedChunk);
        }
        this.buffered = [];
      }
      return;
    }

    this.accumulate(copy);
    this.options.onAudioChunk(copy);
  }

  release(): void {
    if (!this.holding) return;
    const heldMs = this.now() - this.pressAtMs;
    this.holding = false;

    if (heldMs < this.minHoldMs) {
      this.buffered = [];
      this.options.onShortPress?.();
      return;
    }

    if (!this.confirmed) {
      const chunksToFlush = this.buffered;
      const rms = computeRms(chunksToFlush);
      this.buffered = [];
      if (rms < this.silenceRmsThreshold) {
        this.options.onSilentCapture?.();
        return;
      }
      this.confirmed = false;
      void this.options.onActivityStart();
      for (const chunk of chunksToFlush) {
        this.accumulate(chunk);
        this.options.onAudioChunk(chunk);
      }
      void this.options.onActivityEnd();
      return;
    }

    this.confirmed = false;
    const overallRms =
      this.sampleCount === 0 ? 0 : Math.sqrt(this.sumSquares / this.sampleCount);
    if (overallRms < this.silenceRmsThreshold) {
      this.options.onSilentCapture?.();
    }
    void this.options.onActivityEnd();
  }

  private accumulate(chunk: Buffer): void {
    const frames = Math.floor(chunk.length / 2);
    for (let i = 0; i < frames; i += 1) {
      const normalized = chunk.readInt16LE(i * 2) / 32768;
      this.sumSquares += normalized * normalized;
      this.sampleCount += 1;
    }
  }
}

/**
 * Dev-only TTY toggle fallback: Space or Enter toggles press/release.
 * POSIX/macOS terminals do not reliably emit key-up events.
 */
export function createKeyboardPttInput(
  stdin: NodeJS.ReadStream = process.stdin,
): PttInput {
  const pressHandlers = new Set<() => void>();
  const releaseHandlers = new Set<() => void>();
  let active = false;
  let closed = false;

  const onData = (data: Buffer): void => {
    const text = data.toString("utf8");
    if (text === "\u0003") {
      process.emit("SIGINT");
      return;
    }
    if (text !== " " && text !== "\r" && text !== "\n") {
      return;
    }
    active = !active;
    const handlers = active ? pressHandlers : releaseHandlers;
    for (const handler of handlers) {
      handler();
    }
  };

  if (stdin.isTTY) {
    stdin.setRawMode(true);
  }
  stdin.resume();
  stdin.on("data", onData);

  return {
    onPress(handler) {
      pressHandlers.add(handler);
    },
    onRelease(handler) {
      releaseHandlers.add(handler);
    },
    close() {
      if (closed) return;
      closed = true;
      stdin.off("data", onData);
      if (stdin.isTTY) {
        stdin.setRawMode(false);
      }
      stdin.pause();
    },
  };
}
