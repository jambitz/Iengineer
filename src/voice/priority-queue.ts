export type CallPriority = 1 | 2 | 3 | 4;

export interface Call<State = unknown> {
  id: string;
  priority: CallPriority;
  phraseIds: readonly string[];
  createdAt: number;
  isStillValid(state: State): boolean;
}

interface QueuedCall<State> {
  call: Call<State>;
  sequence: number;
}

export interface PriorityCallQueueOptions {
  capacity?: number;
}

const DEFAULT_CAPACITY = 32;
const PRIORITY_FOUR_TTL_MS = 5000;

export class PriorityCallQueue<State = unknown> {
  private readonly calls: QueuedCall<State>[] = [];
  private sequence = 0;
  private readonly capacity: number;

  constructor(options: PriorityCallQueueOptions = {}) {
    this.capacity = options.capacity ?? DEFAULT_CAPACITY;
    if (!Number.isInteger(this.capacity) || this.capacity < 1) {
      throw new RangeError("queue capacity must be a positive integer");
    }
  }

  get size(): number {
    return this.calls.length;
  }

  enqueue(call: Call<State>): boolean {
    if (this.calls.length >= this.capacity) {
      let worstIndex = 0;
      for (let index = 1; index < this.calls.length; index += 1) {
        const candidate = this.calls[index];
        const worst = this.calls[worstIndex];
        if (
          candidate !== undefined &&
          worst !== undefined &&
          candidate.call.priority > worst.call.priority
        ) {
          worstIndex = index;
        }
      }
      const worst = this.calls[worstIndex];
      if (
        worst === undefined ||
        call.priority > worst.call.priority ||
        (call.priority === worst.call.priority && call.priority !== 1)
      ) {
        return false;
      }
      this.calls.splice(worstIndex, 1);
    }

    this.calls.push({ call, sequence: this.sequence });
    this.sequence += 1;
    return true;
  }

  takeNext(state: State, now: number): Call<State> | undefined {
    let nextIndex = -1;
    for (let index = 0; index < this.calls.length; ) {
      const queued = this.calls[index];
      if (queued === undefined) {
        index += 1;
        continue;
      }
      const expired =
        queued.call.priority === 4 && now - queued.call.createdAt >= PRIORITY_FOUR_TTL_MS;
      if (expired || !queued.call.isStillValid(state)) {
        this.calls.splice(index, 1);
        continue;
      }
      const next = nextIndex === -1 ? undefined : this.calls[nextIndex];
      if (
        next === undefined ||
        queued.call.priority < next.call.priority ||
        (queued.call.priority === next.call.priority && queued.sequence < next.sequence)
      ) {
        nextIndex = index;
      }
      index += 1;
    }

    return nextIndex === -1 ? undefined : this.calls.splice(nextIndex, 1)[0]?.call;
  }
}
