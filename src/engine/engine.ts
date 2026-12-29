import {
  SESSION_FLAGS_CAUTION,
  SESSION_FLAGS_CHECKERED,
  SESSION_FLAGS_WHITE,
  TRACK_LOCATION_NOT_IN_WORLD,
  TRACK_LOCATION_OFF_TRACK,
  TRACK_LOCATION_ON_TRACK,
  type CarFrame,
  type Frame,
  type SessionInfo,
} from "../contracts";

/**
 * Every value the engine reports is either a measurement with the number of
 * samples behind it, or an explicit "unknown". Missing or stale data is never
 * guessed.
 */
export type Ok<T> = { status: "ok"; value: T; sampleCount: number };
export type Unknown = { status: "unknown"; reason: string };
export type Estimate<T> = Ok<T> | Unknown;

export interface OrderEntry {
  carIdx: number;
  driverName: string | null;
  carNumber: string | null;
  /** `lap + lapDistFraction`, unwrapped at the line. */
  progress: number;
  isPlayer: boolean;
}

export interface GapResult {
  /** Seconds between the player and the adjacent car. */
  gapSeconds: number;
  /** Whole laps between them (0 when less than a lap apart). */
  lapsApart: number;
}

export type LapsToCatch =
  | { closing: false; confidence: PaceConfidence }
  | {
      closing: true;
      laps: number;
      beforeFinish: boolean | "unknown";
      confidence: PaceConfidence;
    };

export type PaceConfidence = "low" | "normal";

export interface LapsRemainingInputs {
  sessionNum: number | null;
  sessionType: string | null;
  sessionLaps: string | null;
  sessionTime: string | null;
  sessionTimeSeconds: number;
  sessionLapsRemainEx: number | null;
  sessionTimeRemainSeconds: number | null;
  sessionFlags: number | null;
  leaderPaceSecondsPerLap: number | null;
  leaderCurrentLap: number | null;
  leaderLastLapTimeSeconds: number | null;
}

export interface PaceDropValue {
  firstHalfMedianSeconds: number;
  lastHalfMedianSeconds: number;
  /** 0.5 s tiers warned so far in this stint (0 until the first). */
  warningCount: number;
}

export interface FastestLapHolder {
  carIdx: number;
  driverName: string | null;
  carNumber: string | null;
  lapTimeSeconds: number;
}

export interface CompletedLapValue {
  lap: number;
  lapTimeSeconds: number | null;
  countedAsClean: boolean | null;
  reasons: string[];
}

export interface FastestLapValue {
  overall: FastestLapHolder | null;
  inPlayerClass: FastestLapHolder | null;
  /** True on the frame the holder or the time changed (an event to announce). */
  changed: boolean;
}

export interface LapsRemainingValue {
  laps: number;
  /** True for the estimate in a timed race, false when the session reports it. */
  estimated: boolean;
  confidence?: PaceConfidence;
}

/** A car physically next to the player on the road, whatever its race position. */
export interface TrackNeighbour {
  carIdx: number;
  /** Null when the history does not reach that far. */
  gapSeconds: number | null;
  /** Race only. Positive: that car has done more laps than the player. */
  lapDifference: number | null;
}

export interface DriverSummary {
  carIdx: number;
  carNumber: string | null;
  name: string | null;
  isPlayer: boolean;
  /** By track progress in a race, by best lap otherwise; null without data. */
  position: number | null;
  classPosition: number | null;
  lastLapSeconds: number | null;
  bestLapSeconds: number | null;
  /** Mean of every clean lap seen this session. */
  averageLapSeconds: number | null;
  cleanLapCount: number;
  /** Race only. Positive: the car is ahead of the player. Null when unknown. */
  gapToPlayerSeconds: number | null;
  lapsApart: number | null;
  onPitRoad: boolean;
  offTrack: boolean;
}

export interface EngineState {
  /** Class position when the player took the flag; absent until then. */
  playerFinishPosition?: number | null;
  sessionKind: "race" | "qualifying" | "practice" | "other" | null;
  playerIncidents: Estimate<number>;
  field: Estimate<DriverSummary[]>;
  carInFrontOnTrack: Estimate<TrackNeighbour>;
  carBehindOnTrack: Estimate<TrackNeighbour>;
  progress: Estimate<number>;
  order: Estimate<OrderEntry[]>;
  gapAhead: Estimate<GapResult>;
  gapBehind: Estimate<GapResult>;
  /** Whether the adjacent same-class car ahead is within one second. */
  battleAhead: Estimate<boolean>;
  /** Whether the adjacent same-class car behind is within one second. */
  battleBehind: Estimate<boolean>;
  /** The player's closing rate relative to the car ahead. */
  closingRateSecondsPerLap: Estimate<number>;
  /** Laps for the player to catch the car ahead. */
  lapsToCatch: Estimate<LapsToCatch>;
  /** The car behind's closing rate relative to the player. */
  closingRateBehindSecondsPerLap: Estimate<number>;
  /** Laps for the car behind to catch the player. */
  lapsToCatchBehind: Estimate<LapsToCatch>;
  paceSecondsPerLap: Estimate<number>;
  paceConfidence: PaceConfidence | null;
  paceDrop: Estimate<PaceDropValue>;
  fastestLap: Estimate<FastestLapValue>;
  lapsRemaining: Estimate<LapsRemainingValue>;
  lapsRemainingInputs: LapsRemainingInputs;
  fuelPerLap: Estimate<number>;
  lapsOfFuel: Estimate<number>;
  completedLap: CompletedLapValue | null;
}

export interface EngineConfig {
  /** Clean laps kept for pace and fuel-per-lap. Default 5. */
  paceWindow?: number;
  /** Minimum clean laps before a pace estimate. Default 3. */
  minPaceLaps?: number;
  /** Minimum clean fuel samples before a fuel estimate. Default 2. */
  minFuelLaps?: number;
  /** Closing rates below this (s/lap) report `{ closing: false }`. Default 0.1. */
  closingRateThresholdSecondsPerLap?: number;
  /** Clean laps needed in a stint before the pace-drop comparison. Default 10. */
  paceDropLaps?: number;
  /** Slowdown (s) that triggers a pace-drop warning. Default 0.5. */
  paceDropSeconds?: number;
  /** A clean lap may be at most this fraction of the recent-lap median. Default 1.07. */
  cleanLapMaxFractionOfMedian?: number;
  /** Seconds of (progress, time) history kept per car for gap interpolation. Default 30. */
  historySeconds?: number;
}

export interface Engine {
  update(frame: Frame, session?: SessionInfo): EngineState;
}

type SessionKind = "race" | "qualifying" | "practice" | "other";

interface Sample {
  progress: number;
  sessionTime: number;
}

interface CarState {
  progress: number | undefined;
  lastLap: number | undefined;
  history: Sample[];
  cleanLaps: number[];
  cleanLapTotalSeconds: number;
  cleanLapCount: number;
  initialized: boolean;
  fuelStartLiters: number | null;
  incidentsAtLapStart: number | null;
  dirty: boolean;
  lapDisqualifiers: Set<string>;
}

const DEFAULTS = {
  paceWindow: 5,
  minPaceLaps: 3,
  minFuelLaps: 2,
  closingRateThresholdSecondsPerLap: 0.1,
  paceDropLaps: 10,
  paceDropSeconds: 0.5,
  cleanLapMaxFractionOfMedian: 1.07,
  historySeconds: 30,
} as const;

const MAX_HISTORY_SAMPLES = 2000;
/** A bigger step than this means the lap counter and the fraction disagree. */
const PROGRESS_WRAP_THRESHOLD = 0.5;
const BATTLE_GAP_THRESHOLD_SECONDS = 1;

function ok<T>(value: T, sampleCount: number): Ok<T> {
  return { status: "ok", value, sampleCount };
}

function unknown(reason: string): Unknown {
  return { status: "unknown", reason };
}

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[middle];
  }
  const low = sorted[middle - 1];
  const high = sorted[middle];
  if (low === undefined || high === undefined) {
    return undefined;
  }
  return (low + high) / 2;
}

function classifySession(sessionType: string | undefined): SessionKind | undefined {
  if (sessionType === undefined) {
    return undefined;
  }
  const value = sessionType.toLowerCase();
  if (value.includes("race")) {
    return "race";
  }
  if (value.includes("qualif")) {
    return "qualifying";
  }
  if (value.includes("practice") || value.includes("test") || value.includes("warmup")) {
    return "practice";
  }
  return "other";
}

/**
 * Unwraps `lap + lapDistFraction` at the line. The lap counter and the fraction
 * can update on different frames; when they disagree by more than half a lap we
 * hold the previous value rather than report a one-frame jump.
 */
function nextProgress(previous: number | undefined, raw: number): number {
  if (previous !== undefined && Math.abs(raw - previous) > PROGRESS_WRAP_THRESHOLD) {
    return previous;
  }
  return raw;
}

/** The session time the car was at `target` progress, interpolated, or undefined. */
function timeAtProgress(history: readonly Sample[], target: number): number | undefined {
  for (let i = history.length - 1; i > 0; i -= 1) {
    const a = history[i - 1];
    const b = history[i];
    if (a === undefined || b === undefined) {
      continue;
    }
    if (target >= a.progress && target <= b.progress) {
      const span = b.progress - a.progress;
      if (span <= 0) {
        return a.sessionTime;
      }
      const fraction = (target - a.progress) / span;
      return a.sessionTime + fraction * (b.sessionTime - a.sessionTime);
    }
  }
  return undefined;
}

function sameHolder(a: FastestLapHolder | undefined, b: FastestLapHolder | null): boolean {
  if (a === undefined || b === null) {
    return a === undefined && b === null;
  }
  return a.carIdx === b.carIdx && a.lapTimeSeconds === b.lapTimeSeconds;
}

/**
 * Turns a frame sequence into the numbers the spotter and engineer report.
 * Pure: state lives in the instance, there is no clock, I/O or SDK call, so the
 * same input sequence always yields the same output.
 */
export function createEngine(config: EngineConfig = {}): Engine {
  const paceWindow = config.paceWindow ?? DEFAULTS.paceWindow;
  const minPaceLaps = config.minPaceLaps ?? DEFAULTS.minPaceLaps;
  const minFuelLaps = config.minFuelLaps ?? DEFAULTS.minFuelLaps;
  const closingThreshold =
    config.closingRateThresholdSecondsPerLap ?? DEFAULTS.closingRateThresholdSecondsPerLap;
  const paceDropLaps = config.paceDropLaps ?? DEFAULTS.paceDropLaps;
  const paceDropSeconds = config.paceDropSeconds ?? DEFAULTS.paceDropSeconds;
  const cleanLapMaxFraction =
    config.cleanLapMaxFractionOfMedian ?? DEFAULTS.cleanLapMaxFractionOfMedian;
  const historySeconds = config.historySeconds ?? DEFAULTS.historySeconds;

  let carStates = new Map<number, CarState>();
  let sessionNum: number | undefined;
  let playerFinish: { position: number | null; classPosition: number | null } | undefined;
  let lastSessionTimeSeconds: number | undefined;
  let currentSession: SessionInfo | undefined;
  let driverNames = new Map<number, string>();
  let driverCarNumbers = new Map<number, string | null>();
  let driverClasses = new Map<number, number | null>();
  let fuelSamples: number[] = [];
  let stintCleanLaps: number[] = [];
  let stintWarnedTier = 0;
  let playerInPit = false;
  let lastFastestOverall: FastestLapHolder | undefined;
  let lastFastestClass: FastestLapHolder | undefined;
  let currentFuel: number | null = null;
  let currentIncidents: number | null = null;
  let cautionActive = false;

  function resetState(): void {
    playerFinish = undefined;
    carStates = new Map();
    fuelSamples = [];
    stintCleanLaps = [];
    stintWarnedTier = 0;
    playerInPit = false;
    lastFastestOverall = undefined;
    lastFastestClass = undefined;
  }

  function absorbSession(session: SessionInfo): void {
    const names = new Map<number, string>();
    const carNumbers = new Map<number, string | null>();
    const classes = new Map<number, number | null>();
    for (const driver of session.drivers ?? []) {
      names.set(driver.carIdx, driver.name);
      carNumbers.set(driver.carIdx, driver.carNumber ?? null);
      classes.set(driver.carIdx, driver.classId);
    }
    driverNames = names;
    driverCarNumbers = carNumbers;
    driverClasses = classes;
  }

  function carState(carIdx: number): CarState {
    let state = carStates.get(carIdx);
    if (state === undefined) {
      state = {
        progress: undefined,
        lastLap: undefined,
        history: [],
        cleanLaps: [],
        cleanLapTotalSeconds: 0,
        cleanLapCount: 0,
        initialized: false,
        fuelStartLiters: null,
        incidentsAtLapStart: null,
        dirty: false,
        lapDisqualifiers: new Set(),
      };
      carStates.set(carIdx, state);
    }
    return state;
  }

  function carClassOf(car: CarFrame, carIdx: number): number | null {
    if (car.classId !== null && car.classId !== undefined) {
      return car.classId;
    }
    return driverClasses.get(carIdx) ?? null;
  }

  function withinRecentPace(lapTime: number, cleanLaps: readonly number[]): boolean {
    const reference = median(cleanLaps);
    if (reference === undefined) {
      return true;
    }
    return lapTime <= cleanLapMaxFraction * reference;
  }

  function pushHistory(state: CarState, progress: number, sessionTime: number): void {
    state.history.push({ progress, sessionTime });
    while (
      state.history.length > 0 &&
      sessionTime - (state.history[0]?.sessionTime ?? sessionTime) > historySeconds
    ) {
      state.history.shift();
    }
    while (state.history.length > MAX_HISTORY_SAMPLES) {
      state.history.shift();
    }
  }

  function completeLap(
    state: CarState,
    car: CarFrame,
    isPlayer: boolean,
  ): CompletedLapValue {
    // Only the SDK's own lap time counts. Deriving one from the wall clock would
    // report a value for a field the recording never carried.
    const lapTime = car.lastLapTimeSeconds ?? undefined;
    const withinPace = lapTime !== undefined && withinRecentPace(lapTime, state.cleanLaps);
    const reasons = [...state.lapDisqualifiers];
    const openingLap = state.lastLap === 0;
    if (openingLap) {
      reasons.unshift("opening lap");
    }
    if (lapTime === undefined) {
      reasons.push("lap time unavailable");
    } else if (!withinPace) {
      reasons.push(
        `lap time exceeded ${Math.round(cleanLapMaxFraction * 100)}% of recent median`,
      );
    }
    const clean = !openingLap && !state.dirty && lapTime !== undefined && withinPace;

    if (clean && lapTime !== undefined) {
      state.cleanLaps.push(lapTime);
      state.cleanLapTotalSeconds += lapTime;
      state.cleanLapCount += 1;
      while (state.cleanLaps.length > paceWindow) {
        state.cleanLaps.shift();
      }
      if (isPlayer) {
        stintCleanLaps.push(lapTime);
        const fuelStart = state.fuelStartLiters;
        const fuelEnd = currentFuel;
        if (fuelStart !== null && fuelEnd !== null && fuelEnd <= fuelStart) {
          fuelSamples.push(fuelStart - fuelEnd);
          while (fuelSamples.length > paceWindow) {
            fuelSamples.shift();
          }
        }
      }
    }

    const completedLap: CompletedLapValue = {
      lap: state.lastLap ?? 0,
      lapTimeSeconds: lapTime ?? null,
      countedAsClean: clean,
      reasons: clean ? [] : reasons,
    };
    state.lapDisqualifiers.clear();
    return completedLap;
  }

  function updateCar(
    carIdx: number,
    car: CarFrame,
    sessionTime: number,
    isPlayer: boolean,
  ): CompletedLapValue | undefined {
    const state = carState(carIdx);
    const lap = car.lap;
    const fraction = car.lapDistPct;

    if (lap !== null && fraction !== null) {
      state.progress = nextProgress(state.progress, lap + fraction);
      pushHistory(state, state.progress, sessionTime);
    }

    const advanced = state.lastLap !== undefined && lap !== null && lap > state.lastLap;
    let completedLap: CompletedLapValue | undefined;
    if (advanced) {
      const result = completeLap(state, car, isPlayer);
      if (isPlayer) {
        completedLap = result;
      }
      state.dirty = false;
      state.initialized = true;
      state.fuelStartLiters = currentFuel;
      state.incidentsAtLapStart = currentIncidents;
    } else if (!state.initialized) {
      state.initialized = true;
      state.fuelStartLiters = currentFuel;
      state.incidentsAtLapStart = currentIncidents;
    }

    // Accumulate the disqualifiers for the lap now in progress.
    if (car.onPitRoad === true) {
      state.dirty = true;
      state.lapDisqualifiers.add("pit road");
    }
    if (car.trackSurface === null || car.trackSurface !== TRACK_LOCATION_ON_TRACK) {
      state.dirty = true;
      state.lapDisqualifiers.add("not on track");
    }
    if (cautionActive) {
      state.dirty = true;
      state.lapDisqualifiers.add("caution");
    }
    if (
      isPlayer &&
      currentIncidents !== null &&
      state.incidentsAtLapStart !== null &&
      currentIncidents > state.incidentsAtLapStart
    ) {
      state.dirty = true;
      state.lapDisqualifiers.add("new player incident");
    }

    if (lap !== null) {
      state.lastLap = lap;
    }
    return completedLap;
  }

  return {
    update(frame: Frame, session?: SessionInfo): EngineState {
      if (session !== undefined) {
        currentSession = session;
      }

      const frameSessionNum = frame.sessionNum ?? undefined;
      const sessionRestarted =
        lastSessionTimeSeconds !== undefined && frame.sessionTimeSeconds < lastSessionTimeSeconds;
      if ((frameSessionNum !== undefined && frameSessionNum !== sessionNum) || sessionRestarted) {
        resetState();
        sessionNum = frameSessionNum ?? sessionNum;
      }
      lastSessionTimeSeconds = frame.sessionTimeSeconds;
      if (currentSession !== undefined) {
        absorbSession(currentSession);
      }

      const sessionTime = frame.sessionTimeSeconds;
      currentFuel = frame.player.fuelLiters;
      currentIncidents = frame.player.incidents ?? null;
      cautionActive =
        frame.sessionFlags !== null &&
        frame.sessionFlags !== undefined &&
        (frame.sessionFlags & SESSION_FLAGS_CAUTION) !== 0;

      const playerCarIdx = frame.playerCarIdx ?? currentSession?.driverCarIdx ?? null;
      const carLabelForReason = (carIdx: number | undefined): string => {
        if (carIdx === undefined) {
          return "unknown car";
        }
        if (carIdx === playerCarIdx) {
          return "you";
        }
        const carNumber = driverCarNumbers.get(carIdx);
        const driverName = driverNames.get(carIdx);
        return [carNumber ? `#${carNumber}` : null, driverName || null]
          .filter((part): part is string => part !== null)
          .join(" ") || "unknown car";
      };

      let completedLap: CompletedLapValue | null = null;
      frame.cars.forEach((car, carIdx) => {
        const result = updateCar(carIdx, car, sessionTime, carIdx === playerCarIdx);
        if (result !== undefined) {
          completedLap = result;
        }
      });

      // Reset the pace-drop stint when the player enters pit road.
      let playerOnPit = false;
      if (playerCarIdx !== null) {
        playerOnPit = frame.cars[playerCarIdx]?.onPitRoad === true;
      }
      if (playerOnPit && !playerInPit) {
        stintCleanLaps = [];
        stintWarnedTier = 0;
      }
      playerInPit = playerOnPit;

      const playerState = playerCarIdx !== null ? carStates.get(playerCarIdx) : undefined;
      const playerProgress =
        playerState?.progress ??
        (frame.player.lap !== null && frame.player.lapDistPct !== null
          ? frame.player.lap + frame.player.lapDistPct
          : undefined);

      const sessionEntry =
        sessionNum !== undefined
          ? currentSession?.sessions?.find((entry) => entry.sessionNum === sessionNum)
          : undefined;
      const kind = classifySession(sessionEntry?.sessionType);

      let playerClass: number | null = null;
      if (playerCarIdx !== null) {
        const playerCar = frame.cars[playerCarIdx];
        if (playerCar !== undefined) {
          playerClass = carClassOf(playerCar, playerCarIdx);
        }
      }

      // --- Order: cars of the player's class, sorted by progress ---
      let order: OrderEntry[] | undefined;
      if (kind === "race" && playerClass !== null && playerProgress !== undefined) {
        const entries: OrderEntry[] = [];
        frame.cars.forEach((car, carIdx) => {
          if (carClassOf(car, carIdx) !== playerClass) {
            return;
          }
          const state = carStates.get(carIdx);
          if (state?.progress === undefined) {
            return;
          }
          entries.push({
            carIdx,
            driverName: driverNames.get(carIdx) ?? null,
            carNumber: driverCarNumbers.get(carIdx) ?? null,
            progress: state.progress,
            isPlayer: carIdx === playerCarIdx,
          });
        });
        entries.sort((a, b) => b.progress - a.progress);
        order = entries;
      }
      const playerIndex = order?.findIndex((entry) => entry.isPlayer) ?? -1;

      const rivalGap = (aheadOfPlayer: boolean): Estimate<GapResult> => {
        if (order === undefined || playerIndex < 0) {
          return unknown("gaps are race-only and need the player in the class order");
        }
        const rival = order[aheadOfPlayer ? playerIndex - 1 : playerIndex + 1];
        if (rival === undefined) {
          return unknown(aheadOfPlayer ? "no car ahead" : "no car behind");
        }
        const rivalCar = frame.cars[rival.carIdx];
        if (rivalCar?.onPitRoad === true) {
          return unknown("adjacent car is on pit road");
        }
        if (
          rivalCar?.trackSurface === null ||
          rivalCar?.trackSurface === TRACK_LOCATION_NOT_IN_WORLD
        ) {
          return unknown("adjacent car is not in the world");
        }
        const reference = aheadOfPlayer ? carStates.get(rival.carIdx) : playerState;
        const target = aheadOfPlayer ? playerProgress : rival.progress;
        if (reference === undefined || target === undefined) {
          return unknown("no progress history yet");
        }
        const when = timeAtProgress(reference.history, target);
        if (when === undefined) {
          return unknown("gap is outside the recorded history window");
        }
        const lapsApart = Math.floor(Math.abs(rival.progress - (playerProgress ?? 0)) + 1e-9);
        return ok({ gapSeconds: sessionTime - when, lapsApart }, reference.history.length);
      };

      const gapAhead = rivalGap(true);
      const gapBehind = rivalGap(false);
      const battleForGap = (gap: Estimate<GapResult>): Estimate<boolean> =>
        gap.status === "ok"
          ? ok(Math.abs(gap.value.gapSeconds) <= BATTLE_GAP_THRESHOLD_SECONDS, gap.sampleCount)
          : unknown(gap.reason);
      const battleAhead = battleForGap(gapAhead);
      const battleBehind = battleForGap(gapBehind);

      // --- Pace ---
      const paceOf = (state: CarState | undefined): number | undefined => {
        if (state === undefined || state.cleanLaps.length < minPaceLaps) {
          return undefined;
        }
        return median(state.cleanLaps);
      };
      const estimateCatch = (
        gap: Estimate<GapResult>,
        chaserPace: number | undefined,
        targetPace: number | undefined,
        chaserCarIdx: number | undefined,
        targetCarIdx: number | undefined,
      ): { closingRate: Estimate<number>; lapsToCatch: Estimate<LapsToCatch> } => {
        let reason: string;
        if (kind !== "race") {
          reason = "gaps are race-only";
        } else if (gap.status === "unknown") {
          reason = gap.reason;
        } else if (chaserPace === undefined) {
          reason = `fewer than ${minPaceLaps} clean laps for ${carLabelForReason(chaserCarIdx)}`;
        } else if (targetPace === undefined) {
          reason = `fewer than ${minPaceLaps} clean laps for ${carLabelForReason(targetCarIdx)}`;
        } else {
          const rate = targetPace - chaserPace;
          const chaserLapCount =
            chaserCarIdx === undefined ? 0 : (carStates.get(chaserCarIdx)?.cleanLaps.length ?? 0);
          const targetLapCount =
            targetCarIdx === undefined ? 0 : (carStates.get(targetCarIdx)?.cleanLaps.length ?? 0);
          const confidence: PaceConfidence =
            Math.min(chaserLapCount, targetLapCount) >= 5 ? "normal" : "low";
          return {
            closingRate: ok(rate, 2),
            lapsToCatch:
              rate < closingThreshold
                ? ok({ closing: false, confidence }, 2)
                : ok(
                    {
                      closing: true,
                      laps: gap.value.gapSeconds / rate,
                      beforeFinish: "unknown",
                      confidence,
                    },
                    2,
                  ),
          };
        }
        return { closingRate: unknown(reason), lapsToCatch: unknown(reason) };
      };

      const playerPace = paceOf(playerState);
      const pace =
        playerPace !== undefined
          ? ok(playerPace, playerState?.cleanLaps.length ?? 0)
          : unknown(`fewer than ${minPaceLaps} clean laps`);
      const paceConfidence: PaceConfidence | null =
        playerPace === undefined
          ? null
          : (playerState?.cleanLaps.length ?? 0) >= 5
            ? "normal"
            : "low";

      // --- Closing rate and laps to catch ---
      const aheadCarIdx =
        playerIndex >= 0 ? order?.[playerIndex - 1]?.carIdx : undefined;
      const opponentPace =
        aheadCarIdx !== undefined ? paceOf(carStates.get(aheadCarIdx)) : undefined;
      const aheadCatch = estimateCatch(
        gapAhead,
        playerPace,
        opponentPace,
        playerCarIdx ?? undefined,
        aheadCarIdx,
      );
      const closingRate = aheadCatch.closingRate;
      let lapsToCatch = aheadCatch.lapsToCatch;

      const behindCarIdx =
        playerIndex >= 0 ? order?.[playerIndex + 1]?.carIdx : undefined;
      const behindPace =
        behindCarIdx !== undefined ? paceOf(carStates.get(behindCarIdx)) : undefined;
      const behindCatch = estimateCatch(
        gapBehind,
        behindPace,
        playerPace,
        behindCarIdx,
        playerCarIdx ?? undefined,
      );
      let lapsToCatchBehind = behindCatch.lapsToCatch;

      // --- Every driver in the session ---
      const positive = (value: number | null | undefined): number | null =>
        typeof value === "number" && value > 0 ? value : null;
      const summaries: DriverSummary[] = [];
      const progressOf = new Map<number, number>();
      frame.cars.forEach((car, carIdx) => {
        const name = driverNames.get(carIdx);
        if (name === undefined || /pace car/i.test(name)) return;
        const state = carStates.get(carIdx);
        const isPlayer = carIdx === playerCarIdx;
        const progress = state?.progress;
        if (progress !== undefined && progress >= 0) progressOf.set(carIdx, progress);
        let gapToPlayerSeconds: number | null = null;
        let lapsApart: number | null = null;
        const inWorld =
          car.trackSurface !== null && car.trackSurface !== TRACK_LOCATION_NOT_IN_WORLD;
        if (
          kind === "race" && !isPlayer && inWorld && car.onPitRoad !== true &&
          state !== undefined && playerState !== undefined &&
          progress !== undefined && playerProgress !== undefined
        ) {
          const ahead = progress > playerProgress;
          const when = ahead
            ? timeAtProgress(state.history, playerProgress)
            : timeAtProgress(playerState.history, progress);
          if (when !== undefined) {
            gapToPlayerSeconds = (ahead ? 1 : -1) * (sessionTime - when);
          }
          lapsApart = Math.floor(Math.abs(progress - playerProgress) + 1e-9);
        }
        summaries.push({
          carIdx,
          carNumber: driverCarNumbers.get(carIdx) ?? null,
          name: name || null,
          isPlayer,
          position: null,
          classPosition: null,
          lastLapSeconds: positive(car.lastLapTimeSeconds),
          bestLapSeconds: positive(car.bestLapTimeSeconds),
          averageLapSeconds:
            state !== undefined && state.cleanLapCount > 0
              ? state.cleanLapTotalSeconds / state.cleanLapCount
              : null,
          cleanLapCount: state?.cleanLapCount ?? 0,
          gapToPlayerSeconds,
          lapsApart,
          onPitRoad: car.onPitRoad === true,
          offTrack: car.trackSurface === TRACK_LOCATION_OFF_TRACK,
        });
      });
      const rankKey = (driver: DriverSummary): number | undefined => {
        if (kind === "race") {
          const progress = progressOf.get(driver.carIdx);
          return progress === undefined ? undefined : -progress;
        }
        return driver.bestLapSeconds ?? undefined;
      };
      const ranked = summaries
        .filter((driver) => rankKey(driver) !== undefined)
        .sort((a, b) => rankKey(a)! - rankKey(b)!);
      const perClass = new Map<number | null, number>();
      ranked.forEach((driver, index) => {
        const classId = carClassOf(frame.cars[driver.carIdx]!, driver.carIdx);
        const classPosition = (perClass.get(classId) ?? 0) + 1;
        perClass.set(classId, classPosition);
        driver.position = index + 1;
        driver.classPosition = classPosition;
      });
      // Others keep driving after the flag, so keep the result at the line.
      const me = summaries.find((driver) => driver.isPlayer);
      if (
        kind === "race" && me !== undefined && playerFinish === undefined &&
        completedLap !== null && ((frame.sessionFlags ?? 0) & SESSION_FLAGS_CHECKERED) !== 0
      ) {
        playerFinish = { position: me.position, classPosition: me.classPosition };
      }
      if (me !== undefined && playerFinish !== undefined) Object.assign(me, playerFinish);
      summaries.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));

      // --- Physical neighbours on the road, in every session type ---
      const playerCarNow = playerCarIdx === null ? undefined : frame.cars[playerCarIdx];
      const onRoad = (car: CarFrame | undefined): car is CarFrame & { lapDistPct: number } =>
        car !== undefined &&
        car.lapDistPct !== null && car.lapDistPct >= 0 &&
        car.onPitRoad !== true &&
        car.trackSurface !== null && car.trackSurface !== TRACK_LOCATION_NOT_IN_WORLD;
      const neighbour = (inFront: boolean): Estimate<TrackNeighbour> => {
        if (!onRoad(playerCarNow)) return unknown("you are not on the road");
        let nearest: { carIdx: number; distance: number } | undefined;
        for (const { carIdx, isPlayer } of summaries) {
          const car = frame.cars[carIdx];
          if (isPlayer || !onRoad(car)) continue;
          const delta = inFront
            ? car.lapDistPct - playerCarNow.lapDistPct
            : playerCarNow.lapDistPct - car.lapDistPct;
          const distance = (delta + 1) % 1;
          if (nearest === undefined || distance < nearest.distance) nearest = { carIdx, distance };
        }
        if (nearest === undefined) return unknown("no other car on the road");
        const rivalState = carStates.get(nearest.carIdx);
        // The chaser's gap: time since the leading car was where the chaser is now.
        const leading = inFront ? rivalState : playerState;
        const when =
          leading?.progress === undefined
            ? undefined
            : timeAtProgress(leading.history, leading.progress - nearest.distance);
        const rivalProgress = rivalState?.progress;
        return ok(
          {
            carIdx: nearest.carIdx,
            gapSeconds: when === undefined ? null : sessionTime - when,
            lapDifference:
              kind === "race" && rivalProgress !== undefined && playerProgress !== undefined
                ? Math.round(
                    rivalProgress - playerProgress - (inFront ? nearest.distance : -nearest.distance),
                  )
                : null,
          },
          1,
        );
      };

      // --- Laps remaining ---
      const sessionLapsLimit = sessionEntry?.sessionLaps ?? undefined;
      const unlimited =
        sessionLapsLimit !== undefined && sessionLapsLimit.toLowerCase() === "unlimited";
      const lapLimited = sessionLapsLimit !== undefined && !unlimited;
      const reportedLaps = frame.sessionLapsRemainEx;
      const timeRemain = frame.sessionTimeRemainSeconds;
      const leaderCarIdx = order?.[0]?.carIdx;
      const leaderCar = leaderCarIdx === undefined ? undefined : frame.cars[leaderCarIdx];
      const leaderPace =
        leaderCarIdx !== undefined ? paceOf(carStates.get(leaderCarIdx)) : undefined;
      const leaderLastLapTime =
        kind === "race" &&
        leaderCar?.lap !== null &&
        leaderCar?.lap !== undefined &&
        leaderCar.lap >= 2 &&
        leaderCar.lastLapTimeSeconds !== null &&
        leaderCar.lastLapTimeSeconds !== undefined &&
        Number.isFinite(leaderCar.lastLapTimeSeconds) &&
        leaderCar.lastLapTimeSeconds > 0
          ? leaderCar.lastLapTimeSeconds
          : undefined;
      const timedEstimate = (): Estimate<LapsRemainingValue> => {
        if (
          kind === "race" &&
          frame.sessionFlags !== null &&
          frame.sessionFlags !== undefined &&
          (frame.sessionFlags & SESSION_FLAGS_CHECKERED) !== 0
        ) {
          return ok({ laps: 0, estimated: true }, 1);
        }
        if (
          kind === "race" &&
          frame.sessionFlags !== null &&
          frame.sessionFlags !== undefined &&
          (frame.sessionFlags & SESSION_FLAGS_WHITE) !== 0
        ) {
          return ok({ laps: 1, estimated: true }, 1);
        }
        if (timeRemain !== null && timeRemain !== undefined) {
          const pace = leaderPace ?? leaderLastLapTime;
          if (pace !== undefined) {
            const laps = Math.floor(timeRemain / pace) + 1;
            return leaderPace === undefined
              ? ok({ laps, estimated: true, confidence: "low" }, 1)
              : ok({ laps, estimated: true }, 1);
          }
        }
        return unknown(
          kind === "race"
            ? "timed race without a clean leader pace or non-opening lap time"
            : "timed session without a leader pace",
        );
      };

      let lapsRemaining: Estimate<LapsRemainingValue>;
      if (lapLimited) {
        lapsRemaining =
          reportedLaps !== null && reportedLaps !== undefined
            ? ok({ laps: reportedLaps, estimated: false }, 1)
            : unknown("lap-limited session without laps remaining");
      } else if (unlimited) {
        lapsRemaining = timedEstimate();
      } else if (reportedLaps !== null && reportedLaps !== undefined) {
        lapsRemaining = ok({ laps: reportedLaps, estimated: false }, 1);
      } else if (timeRemain !== null && timeRemain !== undefined) {
        lapsRemaining = timedEstimate();
      } else {
        lapsRemaining = unknown("no laps- or time-remaining data");
      }

      if (lapsToCatch.status === "ok" && lapsToCatch.value.closing) {
        const beforeFinish =
          lapsRemaining.status === "ok"
            ? lapsToCatch.value.laps <= lapsRemaining.value.laps
            : "unknown";
        lapsToCatch = ok({ ...lapsToCatch.value, beforeFinish }, 2);
      }
      if (lapsToCatchBehind.status === "ok" && lapsToCatchBehind.value.closing) {
        const beforeFinish =
          lapsRemaining.status === "ok"
            ? lapsToCatchBehind.value.laps <= lapsRemaining.value.laps
            : "unknown";
        lapsToCatchBehind = ok(
          {
            ...lapsToCatchBehind.value,
            beforeFinish,
          },
          2,
        );
      }

      // --- Fuel ---
      const fuelPerLapValue =
        fuelSamples.length >= minFuelLaps ? median(fuelSamples) : undefined;
      const fuelPerLap =
        fuelPerLapValue !== undefined
          ? ok(fuelPerLapValue, fuelSamples.length)
          : unknown(`fewer than ${minFuelLaps} clean laps without a refuel`);
      const lapsOfFuel =
        fuelPerLapValue !== undefined && fuelPerLapValue > 0 && currentFuel !== null
          ? ok(currentFuel / fuelPerLapValue, fuelSamples.length)
          : unknown("unknown fuel per lap");

      // --- Pace drop ---
      let paceDrop: Estimate<PaceDropValue>;
      if (stintCleanLaps.length < paceDropLaps) {
        paceDrop = unknown(`fewer than ${paceDropLaps} clean laps in the stint`);
      } else {
        const firstHalf = median(stintCleanLaps.slice(0, 5));
        const lastHalf = median(stintCleanLaps.slice(stintCleanLaps.length - 5));
        if (
          firstHalf === undefined ||
          lastHalf === undefined ||
          lastHalf - firstHalf < paceDropSeconds
        ) {
          paceDrop = unknown("no pace drop");
        } else {
          const tier = Math.floor((lastHalf - firstHalf - paceDropSeconds) / paceDropSeconds) + 1;
          stintWarnedTier = Math.max(stintWarnedTier, tier);
          paceDrop = ok(
            {
              firstHalfMedianSeconds: firstHalf,
              lastHalfMedianSeconds: lastHalf,
              warningCount: stintWarnedTier,
            },
            stintCleanLaps.length,
          );
        }
      }

      // --- Fastest lap ---
      let overall: FastestLapHolder | undefined = undefined;
      let inClass: FastestLapHolder | undefined = undefined;
      frame.cars.forEach((car, carIdx) => {
        const best = car.bestLapTimeSeconds;
        if (best === null || best === undefined) {
          return;
        }
        const holder: FastestLapHolder = {
          carIdx,
          driverName: driverNames.get(carIdx) ?? null,
          carNumber: driverCarNumbers.get(carIdx) ?? null,
          lapTimeSeconds: best,
        };
        if (overall === undefined || best < overall.lapTimeSeconds) {
          overall = holder;
        }
        if (playerClass !== null && carClassOf(car, carIdx) === playerClass) {
          if (inClass === undefined || best < inClass.lapTimeSeconds) {
            inClass = holder;
          }
        }
      });

      let fastestLap: Estimate<FastestLapValue>;
      if (overall === undefined) {
        fastestLap = unknown("no valid best lap time yet");
      } else {
        const changed =
          !sameHolder(lastFastestOverall, overall) || !sameHolder(lastFastestClass, inClass ?? null);
        lastFastestOverall = overall;
        lastFastestClass = inClass;
        fastestLap = ok(
          { overall, inPlayerClass: inClass ?? null, changed },
          frame.cars.length,
        );
      }

      return {
        progress:
          playerProgress !== undefined ? ok(playerProgress, 1) : unknown("no player progress"),
        order:
          order !== undefined
            ? ok(order, order.length)
            : unknown("order needs a race and a known class"),
        gapAhead,
        gapBehind,
        battleAhead,
        battleBehind,
        closingRateSecondsPerLap: closingRate,
        lapsToCatch,
        closingRateBehindSecondsPerLap: behindCatch.closingRate,
        lapsToCatchBehind,
        paceSecondsPerLap: pace,
        paceConfidence,
        paceDrop,
        fastestLap,
        lapsRemaining,
        lapsRemainingInputs: {
          sessionNum: sessionNum ?? null,
          sessionType: sessionEntry?.sessionType ?? null,
          sessionLaps: sessionEntry?.sessionLaps ?? null,
          sessionTime: sessionEntry?.sessionTime ?? null,
          sessionTimeSeconds: sessionTime,
          sessionLapsRemainEx: reportedLaps ?? null,
          sessionTimeRemainSeconds: timeRemain ?? null,
          sessionFlags: frame.sessionFlags ?? null,
          leaderPaceSecondsPerLap: leaderPace ?? null,
          leaderCurrentLap: leaderCar?.lap ?? null,
          leaderLastLapTimeSeconds: leaderCar?.lastLapTimeSeconds ?? null,
        },
        fuelPerLap,
        lapsOfFuel,
        sessionKind: kind ?? null,
        playerIncidents:
          currentIncidents !== null ? ok(currentIncidents, 1) : unknown("incident count unavailable"),
        field: summaries.length > 0 ? ok(summaries, summaries.length) : unknown("no driver data yet"),
        playerFinishPosition: playerFinish?.classPosition ?? null,
        carInFrontOnTrack: neighbour(true),
        carBehindOnTrack: neighbour(false),
        completedLap,
      };
    },
  };
}
