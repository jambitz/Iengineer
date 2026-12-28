import type { Frame } from "../contracts";
import type { EngineState, LapsRemainingValue } from "../engine";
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
  TRACK_LOCATION_ON_TRACK,
} from "../contracts/sdk";
import { ClearCallDebouncer, type SidePresence } from "./clear-debouncer";
import type { Call, CallPriority } from "./priority-queue";
import { phraseIdsForLapTime, phraseIdsForNumber, phraseIdsForNumberWithTenths } from "./phrases";

type FlagName = "yellow" | "blue" | "white" | "checkered";
type GenerationKey = "side" | FlagName;
type EngineEventName = "last-lap" | "laps-remaining" | "lap-update" | "battle" | "fuel-low" | "incident" | "lap-report";
type EngineDirection = "ahead" | "behind";

type SpotterEngineValues = Pick<
  EngineState,
  | "completedLap"
  | "lapsRemaining"
  | "gapAhead"
  | "gapBehind"
  | "lapsToCatch"
  | "lapsToCatchBehind"
  | "fuelPerLap"
  | "lapsOfFuel"
  | "battleAhead"
  | "battleBehind"
>;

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
    }
  | {
      input: "EngineState";
      event: EngineEventName;
      values: SpotterEngineValues;
      direction?: EngineDirection;
    };

export interface SpotterValidationState {
  frame: Frame;
  engineState: EngineState | null;
  straightReady: boolean;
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

export interface SpotterRulesConfig {
  straightSteeringThresholdRad?: number;
  straightThrottleThreshold?: number;
  straightDurationMs?: number;
}

interface PendingEngineCall {
  key: string;
  event: EngineEventName;
  priority: 3 | 4;
  phraseIds: string[];
  frame: Frame;
  createdAtMs: number;
  values: SpotterEngineValues;
  direction?: EngineDirection;
}

const DEFAULT_STRAIGHT_STEERING_THRESHOLD_RAD = 0.1;
const DEFAULT_STRAIGHT_THROTTLE_THRESHOLD = 0.8;
const DEFAULT_STRAIGHT_DURATION_MS = 1000;
/** The sim publishes the last lap time slightly after the line. */
const LAP_REPORT_DELAY_MS = 3000;
const FINAL_LAPS_ANNOUNCED = 4;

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

function snapshotEngineValues(state: EngineState): SpotterEngineValues {
  return {
    completedLap: state.completedLap,
    lapsRemaining: state.lapsRemaining,
    gapAhead: state.gapAhead,
    gapBehind: state.gapBehind,
    lapsToCatch: state.lapsToCatch,
    lapsToCatchBehind: state.lapsToCatchBehind,
    fuelPerLap: state.fuelPerLap,
    lapsOfFuel: state.lapsOfFuel,
    battleAhead: state.battleAhead,
    battleBehind: state.battleBehind,
  };
}

function isFuelLow(state: EngineState | null): boolean | undefined {
  if (
    state === null ||
    state.lapsOfFuel.status !== "ok" ||
    state.lapsRemaining.status !== "ok"
  ) {
    return undefined;
  }
  return state.lapsOfFuel.value < state.lapsRemaining.value.laps + 0.5;
}

function sameLapsRemaining(a: LapsRemainingValue | undefined, b: LapsRemainingValue): boolean {
  return (
    a !== undefined &&
    a.laps === b.laps &&
    a.estimated === b.estimated &&
    a.confidence === b.confidence
  );
}

function phraseIdsForLapsRemaining(value: LapsRemainingValue): string[] {
  if (!Number.isFinite(value.laps) || value.laps <= 0 || value.laps > 999.9) {
    return [];
  }
  if (value.laps === 1 && !value.estimated && value.confidence !== "low") {
    return ["last-lap"];
  }
  return [
    ...(value.estimated || value.confidence === "low" ? ["about"] : []),
    ...phraseIdsForNumberWithTenths(value.laps),
    value.laps === 1 ? "lap-remaining" : "laps-remaining",
  ];
}

function appendNumberPhrase(phraseIds: string[], value: number): boolean {
  if (!Number.isFinite(value) || value < 0 || value > 999.9) {
    return false;
  }
  phraseIds.push(...phraseIdsForNumberWithTenths(value));
  return true;
}

function lapMetricPhraseIds(
  state: EngineState,
  fuelLowActivated: boolean,
): string[] {
  const phraseIds: string[] = [];
  const addGap = (
    direction: EngineDirection,
    gap: EngineState["gapAhead"],
  ): void => {
    if (gap.status !== "ok" || gap.value.gapSeconds < 0) {
      return;
    }
    const numberPhrase: string[] = [];
    if (!appendNumberPhrase(numberPhrase, gap.value.gapSeconds)) {
      return;
    }
    phraseIds.push(
      `gap-${direction}`,
      ...numberPhrase,
      "seconds",
    );
  };
  const addCatch = (
    direction: EngineDirection,
    estimate: EngineState["lapsToCatch"],
  ): void => {
    if (estimate.status !== "ok" || !estimate.value.closing) {
      return;
    }
    const numberPhrase: string[] = [];
    if (!appendNumberPhrase(numberPhrase, estimate.value.laps)) {
      return;
    }
    phraseIds.push(
      `catch-${direction}`,
      ...(estimate.value.confidence === "low" ? ["about"] : []),
      ...numberPhrase,
      "laps",
    );
  };

  addGap("ahead", state.gapAhead);
  addGap("behind", state.gapBehind);
  addCatch("ahead", state.lapsToCatch);
  addCatch("behind", state.lapsToCatchBehind);

  if (state.lapsOfFuel.status === "ok") {
    const numberPhrase: string[] = [];
    if (appendNumberPhrase(numberPhrase, state.lapsOfFuel.value)) {
      if (fuelLowActivated) {
        phraseIds.push("fuel-low", "about", ...numberPhrase, "laps");
      } else if (isFuelLow(state) !== true) {
        phraseIds.push("fuel", "about", ...numberPhrase, "laps");
      }
    }
  }
  return phraseIds;
}

/** Practice and qualifying: own lap time, and in qualifying the standing. */
function lapReportPhraseIds(state: EngineState): string[] {
  if (state.field.status !== "ok") return [];
  const drivers = state.field.value;
  const player = drivers.find((driver) => driver.isPlayer);
  if (player === undefined || player.lastLapSeconds === null) return [];
  const personalBest =
    player.bestLapSeconds !== null && player.lastLapSeconds <= player.bestLapSeconds + 0.0005;
  const phraseIds = [
    personalBest ? "personal-best" : "lap-time",
    ...phraseIdsForLapTime(player.lastLapSeconds),
  ];
  if (state.sessionKind !== "qualifying" || player.classPosition === null) return phraseIds;
  phraseIds.push("position", ...phraseIdsForNumber(player.classPosition));
  // Pole is only unambiguous with a single class on track.
  const leaders = drivers.filter((driver) => driver.classPosition === 1);
  const pole = leaders.length === 1 ? leaders[0]!.bestLapSeconds : null;
  if (pole !== null && player.bestLapSeconds !== null && player.classPosition > 1) {
    const gap = player.bestLapSeconds - pole;
    if (gap >= 0 && gap <= 999.9) {
      phraseIds.push(...phraseIdsForNumberWithTenths(gap), "seconds", "to-pole");
    }
  }
  return phraseIds;
}

export class SpotterRules {
  private readonly straightSteeringThresholdRad: number;
  private readonly straightThrottleThreshold: number;
  private readonly straightDurationMs: number;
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
  private straightStartedAtMs: number | undefined;
  private straightReady = false;
  private pendingEngineCalls = new Map<string, PendingEngineCall>();
  private previousBattleAhead: boolean | undefined;
  private previousBattleBehind: boolean | undefined;
  private previousFuelLow: boolean | undefined;
  private lastCompletedLap: number | undefined;
  private readonly announcedLapsRemaining = new Set<number>();
  private sawFirstHalf = false;
  private halfwayAnnounced = false;
  private previousIncidents: number | undefined;
  private lapReportDueMs: number | undefined;

  constructor(config: SpotterRulesConfig = {}) {
    this.straightSteeringThresholdRad =
      config.straightSteeringThresholdRad ?? DEFAULT_STRAIGHT_STEERING_THRESHOLD_RAD;
    this.straightThrottleThreshold =
      config.straightThrottleThreshold ?? DEFAULT_STRAIGHT_THROTTLE_THRESHOLD;
    this.straightDurationMs = config.straightDurationMs ?? DEFAULT_STRAIGHT_DURATION_MS;
    if (
      !Number.isFinite(this.straightSteeringThresholdRad) ||
      this.straightSteeringThresholdRad < 0
    ) {
      throw new RangeError("straight steering threshold must be non-negative");
    }
    if (
      !Number.isFinite(this.straightThrottleThreshold) ||
      this.straightThrottleThreshold < 0 ||
      this.straightThrottleThreshold > 1
    ) {
      throw new RangeError("straight throttle threshold must be between 0 and 1");
    }
    if (!Number.isFinite(this.straightDurationMs) || this.straightDurationMs <= 0) {
      throw new RangeError("straight duration must be positive");
    }
  }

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
    engineState?: EngineState,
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
    this.updateStraight(frame, createdAtMs);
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
    this.latestValidationState = this.createValidationState(
      frame,
      engineState ?? null,
      this.straightReady,
    );
    this.observeIncidents(frame, createdAtMs, engineState);
    if (engineState !== undefined) {
      this.updateEngineCalls(frame, createdAtMs, engineState);
    }
    if (this.straightReady) {
      events.push(...this.flushPendingEngineCalls());
    }
    return events;
  }

  private updateStraight(frame: Frame, nowMs: number): void {
    const steering = frame.player.steeringAngleRad;
    const throttle = frame.player.throttle;
    const playerCar =
      frame.playerCarIdx === null || frame.playerCarIdx === undefined
        ? undefined
        : frame.cars[frame.playerCarIdx];
    const onStraight =
      playerCar?.onPitRoad === false &&
      playerCar.trackSurface === TRACK_LOCATION_ON_TRACK &&
      steering !== null &&
      throttle !== null &&
      Math.abs(steering) <= this.straightSteeringThresholdRad &&
      throttle >= this.straightThrottleThreshold;
    if (!onStraight) {
      this.straightStartedAtMs = undefined;
      this.straightReady = false;
      return;
    }

    this.straightStartedAtMs ??= nowMs;
    this.straightReady = nowMs - this.straightStartedAtMs >= this.straightDurationMs;
  }

  private updateEngineCalls(
    frame: Frame,
    createdAtMs: number,
    state: EngineState,
  ): void {
    const values = snapshotEngineValues(state);
    this.observeBattle(
      "ahead",
      state.battleAhead,
      frame,
      createdAtMs,
      values,
    );
    this.observeBattle(
      "behind",
      state.battleBehind,
      frame,
      createdAtMs,
      values,
    );

    const lowFuel = isFuelLow(state);
    let fuelLowActivated = false;
    if (lowFuel !== undefined) {
      if (lowFuel && this.previousFuelLow !== true) {
        fuelLowActivated = true;
        if (state.completedLap === null) {
          this.stageEngineCall(
            "fuel-low",
            "fuel-low",
            4,
            this.fuelLowPhrase(state),
            frame,
            createdAtMs,
            values,
          );
        }
      } else if (!lowFuel) {
        this.pendingEngineCalls.delete("fuel-low");
      }
      this.previousFuelLow = lowFuel;
    }

    const completedLap = state.completedLap;
    if (completedLap !== null && completedLap.lap !== this.lastCompletedLap) {
      this.lastCompletedLap = completedLap.lap;
      this.pendingEngineCalls.delete("lap-update");
      if (state.sessionKind === "practice" || state.sessionKind === "qualifying") {
        this.lapReportDueMs = createdAtMs + LAP_REPORT_DELAY_MS;
      } else {
        this.updateLapsRemaining(frame, createdAtMs, completedLap.lap, state, values);
      }
      const phraseIds = lapMetricPhraseIds(state, fuelLowActivated);
      if (phraseIds.length > 0) {
        this.stageEngineCall(
          "lap-update",
          "lap-update",
          4,
          phraseIds,
          frame,
          createdAtMs,
          values,
        );
      }
    }

    if (this.lapReportDueMs !== undefined && createdAtMs >= this.lapReportDueMs) {
      this.lapReportDueMs = undefined;
      this.stageEngineCall(
        "lap-report",
        "lap-report",
        4,
        lapReportPhraseIds(state),
        frame,
        createdAtMs,
        values,
      );
    }
  }

  private observeIncidents(frame: Frame, createdAtMs: number, state?: EngineState): void {
    const incidents = frame.player.incidents;
    if (incidents === null || incidents === undefined) return;
    const previous = this.previousIncidents;
    this.previousIncidents = incidents;
    if (previous === undefined || incidents <= previous || incidents > 999 || state === undefined) {
      return;
    }
    this.stageEngineCall(
      "incident",
      "incident",
      3,
      ["incident-points", ...phraseIdsForNumber(incidents)],
      frame,
      createdAtMs,
      snapshotEngineValues(state),
    );
  }

  private observeBattle(
    direction: EngineDirection,
    estimate: EngineState["battleAhead"],
    frame: Frame,
    createdAtMs: number,
    values: SpotterEngineValues,
  ): void {
    if (estimate.status !== "ok") {
      return;
    }
    const previous =
      direction === "ahead" ? this.previousBattleAhead : this.previousBattleBehind;
    if (direction === "ahead") {
      this.previousBattleAhead = estimate.value;
    } else {
      this.previousBattleBehind = estimate.value;
    }

    const key = `battle-${direction}`;
    if (!estimate.value) {
      this.pendingEngineCalls.delete(key);
      return;
    }
    if (previous !== true) {
      this.stageEngineCall(
        key,
        "battle",
        4,
        [`battle-${direction}`],
        frame,
        createdAtMs,
        values,
        direction,
      );
    }
  }

  /** Spoken at half distance and with 4, 3, 2 and 1 laps to go, once each. */
  private updateLapsRemaining(
    frame: Frame,
    createdAtMs: number,
    completedLaps: number,
    state: EngineState,
    values: SpotterEngineValues,
  ): void {
    this.pendingEngineCalls.delete("laps-remaining");
    if (state.lapsRemaining.status !== "ok") return;
    const remaining = state.lapsRemaining.value;
    const halfway =
      !this.halfwayAnnounced &&
      this.sawFirstHalf &&
      completedLaps >= remaining.laps &&
      remaining.laps > FINAL_LAPS_ANNOUNCED;
    if (completedLaps < remaining.laps) this.sawFirstHalf = true;
    const final =
      remaining.laps <= FINAL_LAPS_ANNOUNCED && !this.announcedLapsRemaining.has(remaining.laps);
    if (!halfway && !final) return;

    const phraseIds = phraseIdsForLapsRemaining(remaining);
    if (phraseIds.length === 0) return;
    if (halfway) this.halfwayAnnounced = true;
    else this.announcedLapsRemaining.add(remaining.laps);
    this.stageEngineCall(
      "laps-remaining",
      remaining.laps === 1 && !remaining.estimated && remaining.confidence !== "low"
        ? "last-lap"
        : "laps-remaining",
      3,
      halfway ? ["halfway", ...phraseIds] : phraseIds,
      frame,
      createdAtMs,
      values,
    );
  }

  private fuelLowPhrase(state: EngineState): string[] {
    if (state.lapsOfFuel.status !== "ok") {
      return [];
    }
    const phraseIds = ["fuel-low", "about"];
    if (!appendNumberPhrase(phraseIds, state.lapsOfFuel.value)) {
      return [];
    }
    phraseIds.push("laps");
    return phraseIds;
  }

  private stageEngineCall(
    key: string,
    event: EngineEventName,
    priority: 3 | 4,
    phraseIds: string[],
    frame: Frame,
    createdAtMs: number,
    values: SpotterEngineValues,
    direction?: EngineDirection,
  ): void {
    if (phraseIds.length === 0) {
      this.pendingEngineCalls.delete(key);
      return;
    }
    this.pendingEngineCalls.set(key, {
      key,
      event,
      priority,
      phraseIds,
      frame,
      createdAtMs,
      values,
      ...(direction === undefined ? {} : { direction }),
    });
  }

  private flushPendingEngineCalls(): SpotterCallEvent[] {
    const events = [...this.pendingEngineCalls.values()].map((pending) =>
      this.createEngineEvent(pending),
    );
    this.pendingEngineCalls.clear();
    return events;
  }

  private createEngineEvent(pending: PendingEngineCall): SpotterCallEvent {
    const sessionNum = pending.frame.sessionNum ?? null;
    const sessionEpoch = this.sessionEpoch;
    const direction = pending.direction;
    const call: Call<SpotterValidationState> = {
      id: `spotter-${this.sequence}`,
      priority: pending.priority,
      phraseIds: pending.phraseIds,
      createdAt: pending.createdAtMs,
      isStillValid: (state) => {
        if (state.sessionEpoch !== sessionEpoch || state.sessionNum !== sessionNum) {
          return false;
        }
        if (!state.straightReady) {
          return false;
        }
        if (pending.event === "laps-remaining" || pending.event === "last-lap") {
          const current = state.engineState?.lapsRemaining;
          return (
            pending.values.lapsRemaining.status === "ok" &&
            current?.status === "ok" &&
            sameLapsRemaining(pending.values.lapsRemaining.value, current.value)
          );
        }
        if (pending.event === "battle" && direction !== undefined) {
          const current =
            direction === "ahead"
              ? state.engineState?.battleAhead
              : state.engineState?.battleBehind;
          return current?.status === "ok" && current.value;
        }
        if (pending.event === "incident") {
          return state.frame.player.incidents === pending.frame.player.incidents;
        }
        return pending.event !== "fuel-low" || isFuelLow(state.engineState) === true;
      },
    };
    this.sequence += 1;
    return {
      call,
      sessionNum,
      sessionTimeSeconds: pending.frame.sessionTimeSeconds,
      trigger: {
        input: "EngineState",
        event: pending.event,
        values: pending.values,
        ...(direction === undefined ? {} : { direction }),
      },
    };
  }

  private resetEngineCallState(): void {
    this.straightStartedAtMs = undefined;
    this.straightReady = false;
    this.pendingEngineCalls.clear();
    this.previousBattleAhead = undefined;
    this.previousBattleBehind = undefined;
    this.previousFuelLow = undefined;
    this.lastCompletedLap = undefined;
    this.announcedLapsRemaining.clear();
    this.sawFirstHalf = false;
    this.halfwayAnnounced = false;
    this.previousIncidents = undefined;
    this.lapReportDueMs = undefined;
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
    this.resetEngineCallState();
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
    this.resetEngineCallState();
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

  private createValidationState(
    frame: Frame,
    engineState: EngineState | null,
    straightReady: boolean,
  ): SpotterValidationState {
    return {
      frame,
      engineState,
      straightReady,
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

  if (event.trigger.input === "EngineState") {
    const direction =
      event.trigger.direction === undefined ? "" : ` direction=${event.trigger.direction}`;
    return (
      `${prefix} input=EngineState event=${event.trigger.event}${direction} ` +
      `values=${JSON.stringify(event.trigger.values)}`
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
