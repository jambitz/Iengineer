import type { Call } from "./priority-queue";

export interface SharedRadioArbiterOptions<State = unknown> {
  /** Spotter priorities <= this threshold immediately interrupt the engineer (default: 2). */
  interruptThreshold?: number;
  playSpotter?: (call: Call<State>) => Promise<void>;
}

/**
 * Coordinates one persistent AudioOutput stream between the spotter queue
 * and streaming engineer responses so they never play concurrently.
 */
export class SharedRadioArbiter<State = unknown> {
  private readonly interruptThreshold: number;
  private engineerActive = false;
  private interruptEngineer: (() => void) | undefined;
  private tail: Promise<void> = Promise.resolve();

  constructor(options: SharedRadioArbiterOptions<State> = {}) {
    this.interruptThreshold = options.interruptThreshold ?? 2;
  }

  get isEngineerSpeaking(): boolean {
    return this.engineerActive;
  }

  /** Notify the arbiter that a spotter call has arrived. */
  notifySpotterCall(call: Pick<Call<State>, "priority">): void {
    if (this.engineerActive && call.priority <= this.interruptThreshold) {
      const interrupt = this.interruptEngineer;
      this.interruptEngineer = undefined;
      interrupt?.();
    }
  }

  /**
   * Run an engineer streaming turn exclusively on the shared audio stream.
   * `onInterrupt` is invoked immediately if a spotter call with priority <= interruptThreshold arrives.
   */
  runEngineerTurn(
    work: () => Promise<void>,
    onInterrupt: () => void,
  ): Promise<void> {
    const run = this.tail.then(async () => {
      this.engineerActive = true;
      this.interruptEngineer = onInterrupt;
      try {
        await work();
      } finally {
        this.engineerActive = false;
        this.interruptEngineer = undefined;
      }
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** Serialize a spotter playback task after any active audio work finishes. */
  runWhenIdle(work: () => Promise<void>): Promise<void> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
