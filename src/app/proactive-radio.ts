import type { Frame } from "../contracts";
import type { EventDriver, RaceEvent, RaceEventType } from "../engine";
import { formatLapTime } from "../agent/tools";

export interface ProactiveRadioOptions {
  /** Minimum time between comments; protects the driver and the API quota. */
  minGapMs?: number;
}

const DEFAULT_MIN_GAP_MS = 20_000;
const STRAIGHT_MS = 1_000;
const MAX_AGE_MS = 15_000;
const FINISH_MAX_AGE_MS = 120_000;
const FINISH_DELAY_MS = 4_000;

/** Decides when a detected event is spoken. Only the latest of each type waits. */
export class ProactiveRadio {
  private readonly minGapMs: number;
  private readonly pending = new Map<RaceEventType, { event: RaceEvent; at: number }>();
  private lastSpokenAt = -Infinity;
  private straightSince: number | undefined;

  constructor({ minGapMs = DEFAULT_MIN_GAP_MS }: ProactiveRadioOptions = {}) {
    this.minGapMs = minGapMs;
  }

  add(events: readonly RaceEvent[], nowMs: number): void {
    for (const event of events) {
      if (event.type === "position-gained") this.pending.delete("position-lost");
      if (event.type === "position-lost") this.pending.delete("position-gained");
      if (event.type === "finish") this.pending.clear();
      this.pending.set(event.type, { event, at: nowMs });
    }
  }

  next(frame: Frame, nowMs: number, busy: boolean): RaceEvent | undefined {
    const straight =
      (frame.player.throttle ?? 0) >= 0.9 && Math.abs(frame.player.steeringAngleRad ?? 1) <= 0.15;
    this.straightSince = straight ? (this.straightSince ?? nowMs) : undefined;

    for (const [type, { at }] of this.pending) {
      if (nowMs - at > (type === "finish" ? FINISH_MAX_AGE_MS : MAX_AGE_MS)) this.pending.delete(type);
    }
    if (busy) return undefined;
    const best = [...this.pending.values()].sort((a, b) => a.event.priority - b.event.priority)[0];
    if (best === undefined) return undefined;
    // After the flag there is nothing left to distract from.
    const ready =
      best.event.type === "finish"
        ? nowMs - best.at >= FINISH_DELAY_MS
        : nowMs - this.lastSpokenAt >= this.minGapMs &&
          this.straightSince !== undefined &&
          nowMs - this.straightSince >= STRAIGHT_MS;
    if (!ready) return undefined;
    this.pending.delete(best.event.type);
    this.lastSpokenAt = nowMs;
    return best.event;
  }
}

function isDriver(value: unknown): value is EventDriver {
  return typeof value === "object" && value !== null && "carNumber" in value;
}

/** The text turn sent to Gemini Live. Names are dropped unless allowed. */
export function eventPrompt(event: RaceEvent, includeDriverNames: boolean): string {
  const facts = Object.fromEntries(
    Object.entries(event.facts).map(([key, value]) => {
      if (isDriver(value)) {
        return [key, includeDriverNames ? value : { carNumber: value.carNumber }];
      }
      if (key.endsWith("Seconds") && typeof value === "number") {
        const isLap = /lap/i.test(key);
        return [key.replace(/Seconds$/, ""), isLap ? formatLapTime(value) : `${value.toFixed(1)} seconds`];
      }
      return [key, value];
    }),
  );
  const length =
    event.type === "finish"
      ? "Give a debrief of four to six sentences: result, pace, incidents and one thing to improve."
      : "One short radio sentence.";
  return (
    `[RACE EVENT: ${event.type}] This is not a question from the driver. Tell the driver about it. ${length} ` +
    `Use only these telemetry facts, no tool call is needed, and skip any that are null: ${JSON.stringify(facts)}`
  );
}
