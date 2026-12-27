import type { Frame } from "../contracts";
import {
  CAR_LEFT_RIGHT_BOTH_SIDES,
  CAR_LEFT_RIGHT_CLEAR,
  CAR_LEFT_RIGHT_LEFT,
  CAR_LEFT_RIGHT_RIGHT,
  CAR_LEFT_RIGHT_TWO_LEFT,
  CAR_LEFT_RIGHT_TWO_RIGHT,
  SESSION_FLAGS_BLUE,
  SESSION_FLAGS_CAUTION,
  SESSION_FLAGS_CAUTION_WAVING,
  SESSION_FLAGS_CHECKERED,
  SESSION_FLAGS_WHITE,
  SESSION_FLAGS_YELLOW,
  SESSION_FLAGS_YELLOW_WAVING,
} from "../contracts/sdk";
import { ClearCallDebouncer, type SidePresence } from "./clear-debouncer";
import type { Call, CallPriority } from "./priority-queue";

type FlagName = "yellow" | "blue" | "white" | "checkered";
type GenerationKey = "side" | FlagName;

interface SideCall {
  phraseId: string;
  meaning: string;
}

interface FlagCall {
  name: FlagName;
  phraseId: string;
  mask: number;
}

export type SpotterTrigger =
  | {
      input: "CarLeftRight";
      previousValue: number | null;
      currentValue: number;
      meaning: string;
    }
  | {
      input: "CarLeftRight";
      previousValue: number | null;
      currentValue: number;
      meaning: "Clear";
      stableForMs: number;
    }
  | {
      input: "SessionFlags";
      previousValue: number | null;
      currentValue: number;
      flag: FlagName;
      activatedMask: number;
    };

export interface SpotterValidationState {
  frame: Frame;
  sessionNum: number | null;
  sessionEpoch: number;
  generations: Readonly<Record<GenerationKey, number>>;
}

export interface SpotterCallEvent {
  call: Call<SpotterValidationState>;
  sessionNum: number | null;
  sessionTimeSeconds: number;
  trigger: SpotterTrigger;
}

const SIDE_CALLS: Partial<Record<number, SideCall>> = {
  [CAR_LEFT_RIGHT_LEFT]: { phraseId: "car-left", meaning: "CarLeft" },
  [CAR_LEFT_RIGHT_RIGHT]: { phraseId: "car-right", meaning: "CarRight" },
  [CAR_LEFT_RIGHT_BOTH_SIDES]: { phraseId: "three-wide", meaning: "CarLeftRight" },
  [CAR_LEFT_RIGHT_TWO_LEFT]: { phraseId: "two-cars-left", meaning: "Cars2Left" },
  [CAR_LEFT_RIGHT_TWO_RIGHT]: { phraseId: "two-cars-right", meaning: "Cars2Right" },
};

const FLAG_CALLS: readonly FlagCall[] = [
  {
    name: "yellow",
    phraseId: "yellow-flag",
    mask:
      SESSION_FLAGS_YELLOW |
      SESSION_FLAGS_YELLOW_WAVING |
      SESSION_FLAGS_CAUTION |
      SESSION_FLAGS_CAUTION_WAVING,
  },
  { name: "blue", phraseId: "blue-flag", mask: SESSION_FLAGS_BLUE },
  { name: "white", phraseId: "white-flag", mask: SESSION_FLAGS_WHITE },
  { name: "checkered", phraseId: "checkered-flag", mask: SESSION_FLAGS_CHECKERED },
];

function initialGenerations(): Record<GenerationKey, number> {
  return { side: 0, yellow: 0, blue: 0, white: 0, checkered: 0 };
}

function isSideValue(value: number | null): boolean {
  return value !== null && SIDE_CALLS[value] !== undefined;
}

function presenceFor(value: number | null): SidePresence {
  if (isSideValue(value)) {
    return "side";
  }
  return value === CAR_LEFT_RIGHT_CLEAR ? "clear" : "unknown";
}

function isOpeningRaceLap(frame: Frame, sessionType: string | undefined): boolean {
  return (
    sessionType === "Race" &&
    (frame.player.lap === null || frame.player.lap <= 1)
  );
}

export class SpotterRules {
  private initialized = false;
  private sessionNum: number | null = null;
  private sessionEpoch = 0;
  private lastSessionTimeSeconds: number | undefined;
  private previousCarLeftRight: number | null | undefined;
  private lastSideState: number | undefined;
  private previousKnownFlags: number | undefined;
  private readonly flagActive: Partial<Record<FlagName, boolean>> = {};
  private generations = initialGenerations();
  private clearDebouncer = new ClearCallDebouncer();
  private clearStartedAtMs: number | undefined;
  private latestValidationState: SpotterValidationState | undefined;
  private sequence = 0;

  get validationState(): SpotterValidationState {
    if (this.latestValidationState === undefined) {
      throw new Error("spotter rules have not received a frame");
    }
    return this.latestValidationState;
  }

  update(
    frame: Frame,
    createdAtMs = frame.sessionTimeSeconds * 1000,
    sessionType?: string,
  ): SpotterCallEvent[] {
    if (!Number.isFinite(createdAtMs)) {
      throw new RangeError("call creation time must be finite");
    }
    const sessionNum = frame.sessionNum ?? null;
    if (
      !this.initialized ||
      sessionNum !== this.sessionNum ||
      (this.lastSessionTimeSeconds !== undefined &&
        frame.sessionTimeSeconds < this.lastSessionTimeSeconds)
    ) {
      this.resetForSession(sessionNum);
    }

    const events: SpotterCallEvent[] = [];
    const nowMs = frame.sessionTimeSeconds * 1000;
    const carLeftRight = frame.carLeftRight;
    const previousCarLeftRight = this.previousCarLeftRight;

    if (carLeftRight !== previousCarLeftRight) {
      this.generations.side += 1;
      const sideCall = carLeftRight === null ? undefined : SIDE_CALLS[carLeftRight];
      if (carLeftRight !== null && sideCall !== undefined) {
        events.push(
          this.createEvent(
            frame,
            createdAtMs,
            "side",
            1,
            [sideCall.phraseId],
            carLeftRight,
            {
              input: "CarLeftRight",
              previousValue: previousCarLeftRight ?? null,
              currentValue: carLeftRight,
              meaning: sideCall.meaning,
            },
          ),
        );
      }
    }
    if (carLeftRight !== null && isSideValue(carLeftRight)) {
      this.lastSideState = carLeftRight;
    }

    const presence = presenceFor(carLeftRight);
    if (presence === "clear") {
      this.clearStartedAtMs ??= nowMs;
    } else {
      this.clearStartedAtMs = undefined;
    }
    if (this.clearDebouncer.update(presence, nowMs)) {
      events.push(
        this.createEvent(
          frame,
          createdAtMs,
          "side",
          1,
          ["clear"],
          CAR_LEFT_RIGHT_CLEAR,
          {
            input: "CarLeftRight",
            previousValue: this.lastSideState ?? null,
            currentValue: CAR_LEFT_RIGHT_CLEAR,
            meaning: "Clear",
            stableForMs: Math.round(nowMs - (this.clearStartedAtMs ?? nowMs)),
          },
        ),
      );
      this.clearStartedAtMs = undefined;
    }
    this.previousCarLeftRight = carLeftRight;

    const flags = frame.sessionFlags;
    if (flags !== null && flags !== undefined && Number.isInteger(flags) && flags >= 0) {
      const previousKnownFlags = this.previousKnownFlags ?? null;
      for (const flagCall of FLAG_CALLS) {
        const active = (flags & flagCall.mask) !== 0;
        const wasActive = this.flagActive[flagCall.name];
        if (wasActive !== active) {
          this.generations[flagCall.name] += 1;
          if (
            active &&
            !(flagCall.name === "blue" && isOpeningRaceLap(frame, sessionType))
          ) {
            events.push(
              this.createEvent(
                frame,
                createdAtMs,
                flagCall.name,
                2,
                [flagCall.phraseId],
                flagCall.mask,
                {
                  input: "SessionFlags",
                  previousValue: previousKnownFlags,
                  currentValue: flags,
                  flag: flagCall.name,
                  activatedMask: flags & flagCall.mask,
                },
              ),
            );
          }
          this.flagActive[flagCall.name] = active;
        }
      }
      this.previousKnownFlags = flags;
    }

    this.lastSessionTimeSeconds = frame.sessionTimeSeconds;
    this.latestValidationState = this.createValidationState(frame);
    return events;
  }

  reset(): void {
    this.sessionEpoch += 1;
    this.initialized = false;
    this.lastSessionTimeSeconds = undefined;
    this.previousCarLeftRight = undefined;
    this.lastSideState = undefined;
    this.previousKnownFlags = undefined;
    for (const flagCall of FLAG_CALLS) {
      delete this.flagActive[flagCall.name];
    }
    this.generations = initialGenerations();
    this.clearDebouncer = new ClearCallDebouncer();
    this.clearStartedAtMs = undefined;
    this.latestValidationState = undefined;
  }

  private resetForSession(sessionNum: number | null): void {
    if (this.initialized) {
      this.sessionEpoch += 1;
    }
    this.initialized = true;
    this.sessionNum = sessionNum;
    this.lastSessionTimeSeconds = undefined;
    this.previousCarLeftRight = undefined;
    this.lastSideState = undefined;
    this.previousKnownFlags = undefined;
    for (const flagCall of FLAG_CALLS) {
      delete this.flagActive[flagCall.name];
    }
    this.generations = initialGenerations();
    this.clearDebouncer = new ClearCallDebouncer();
    this.clearStartedAtMs = undefined;
    this.latestValidationState = undefined;
  }

  private createEvent(
    frame: Frame,
    createdAtMs: number,
    key: GenerationKey,
    priority: CallPriority,
    phraseIds: readonly string[],
    expectedValue: number,
    trigger: SpotterTrigger,
  ): SpotterCallEvent {
    const sessionNum = frame.sessionNum ?? null;
    const sessionEpoch = this.sessionEpoch;
    const generation = this.generations[key];
    const call: Call<SpotterValidationState> = {
      id: `spotter-${this.sequence}`,
      priority,
      phraseIds,
      createdAt: createdAtMs,
      isStillValid: (state) => {
        if (
          state.sessionEpoch !== sessionEpoch ||
          state.sessionNum !== sessionNum ||
          state.generations[key] !== generation
        ) {
          return false;
        }
        if (key === "side") {
          return state.frame.carLeftRight === expectedValue;
        }
        const currentFlags = state.frame.sessionFlags;
        return (
          currentFlags !== null &&
          currentFlags !== undefined &&
          Number.isInteger(currentFlags) &&
          currentFlags >= 0 &&
          (currentFlags & expectedValue) !== 0
        );
      },
    };
    this.sequence += 1;
    return {
      call,
      sessionNum,
      sessionTimeSeconds: frame.sessionTimeSeconds,
      trigger,
    };
  }

  private createValidationState(frame: Frame): SpotterValidationState {
    return {
      frame,
      sessionNum: frame.sessionNum ?? null,
      sessionEpoch: this.sessionEpoch,
      generations: { ...this.generations },
    };
  }
}

export function formatSpotterCall(event: SpotterCallEvent): string {
  const session = event.sessionNum === null ? "unknown" : String(event.sessionNum);
  const prefix =
    `[spotter] session=${session} time=${event.sessionTimeSeconds.toFixed(3)}s ` +
    `call=${event.call.phraseIds.join("+")} id=${event.call.id} ` +
    `priority=${event.call.priority}`;

  if (event.trigger.input === "CarLeftRight") {
    const previous =
      event.trigger.previousValue === null
        ? "unknown"
        : String(event.trigger.previousValue);
    return (
      `${prefix} input=CarLeftRight ${previous}->${event.trigger.currentValue} ` +
      `(${event.trigger.meaning})` +
      ("stableForMs" in event.trigger
        ? ` stable=${event.trigger.stableForMs}ms`
        : "")
    );
  }

  return (
    `${prefix} input=SessionFlags ${formatMask(event.trigger.previousValue)}->` +
    `${formatMask(event.trigger.currentValue)} flag=${event.trigger.flag} ` +
    `activationMask=${formatMask(event.trigger.activatedMask)}`
  );
}

function formatMask(value: number | null): string {
  return value === null ? "unknown" : `0x${value.toString(16)}`;
}
