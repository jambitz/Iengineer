import type { CarFrame, Frame, SessionDriver, SessionEntry, SessionInfo } from "../../contracts";
import type { Engine, EngineState } from "../engine";

/** `TrackLocation.OnTrack` from the iRacing SDK. */
export const ON_TRACK = 3;
/** `TrackLocation.OffTrack`. */
export const OFF_TRACK = 0;
/** `TrackLocation.NotInWorld`. */
export const NOT_IN_WORLD = -1;

/** A car that moves at a constant speed along the lap. */
export interface SimCar {
  /** Must equal the car's position in the array; `frame.cars` is indexed by car index. */
  carIdx: number;
  classId: number | null;
  /** Progress (`lap + lapDistPct`) at session time 0. */
  startProgress: number;
  /** Progress units added per second of session time. */
  speed: number;
  /** `CarIdxLastLapTime` for the lap that just ended, by completed-lap number. */
  lastLapTimeSeconds?: (completedLaps: number) => number | null;
  bestLapTimeSeconds?: number | null;
  onPitRoad?: (sessionTimeSeconds: number) => boolean;
  trackSurface?: (sessionTimeSeconds: number) => number | null;
}

export interface SimOptions {
  cars: SimCar[];
  playerCarIdx: number;
  /** Player fuel, by completed-lap number; defaults to full and untracked. */
  playerFuelLiters?: (completedLaps: number) => number | null;
  playerIncidents?: (sessionTimeSeconds: number) => number | null;
  durationSeconds: number;
  stepSeconds: number;
  sessionNum?: number;
  sessionFlags?: number | null;
  sessionLapsRemainEx?: number | null;
  sessionTimeRemainSeconds?: number | null;
}

/**
 * Builds a frame sequence for cars driving at constant speed. `frame.cars` is
 * indexed by car index, so the cars must be passed with contiguous 0-based
 * `carIdx` (this is asserted).
 */
export function simulate(options: SimOptions): Frame[] {
  const cars = [...options.cars].sort((a, b) => a.carIdx - b.carIdx);
  cars.forEach((car, index) => {
    if (car.carIdx !== index) {
      throw new Error(`cars must have contiguous 0-based carIdx, got ${car.carIdx} at ${index}`);
    }
  });

  const sessionNum = options.sessionNum ?? 1;
  const steps = Math.round(options.durationSeconds / options.stepSeconds);
  const frames: Frame[] = [];

  for (let step = 0; step <= steps; step += 1) {
    const sessionTimeSeconds = Number((step * options.stepSeconds).toFixed(6));
    const carFrames: CarFrame[] = [];
    let playerCompletedLaps = 0;
    let playerLap = 1;
    let playerPct = 0;

    for (const car of cars) {
      const progress = car.startProgress + car.speed * sessionTimeSeconds;
      const lap = Math.floor(progress) + 1;
      const completedLaps = Math.floor(progress) - Math.floor(car.startProgress);
      if (car.carIdx === options.playerCarIdx) {
        playerCompletedLaps = completedLaps;
        playerLap = lap;
        playerPct = progress - Math.floor(progress);
      }
      carFrames.push({
        lap,
        lapDistPct: progress - Math.floor(progress),
        position: null,
        onPitRoad: car.onPitRoad?.(sessionTimeSeconds) ?? false,
        trackSurface: car.trackSurface?.(sessionTimeSeconds) ?? ON_TRACK,
        classId: car.classId,
        lastLapTimeSeconds:
          car.lastLapTimeSeconds !== undefined && completedLaps >= 1
            ? car.lastLapTimeSeconds(completedLaps)
            : null,
        bestLapTimeSeconds: car.bestLapTimeSeconds ?? null,
      });
    }

    frames.push({
      sessionTimeSeconds,
      sessionNum,
      playerCarIdx: options.playerCarIdx,
      sessionFlags: options.sessionFlags ?? null,
      sessionLapsRemainEx: options.sessionLapsRemainEx ?? null,
      sessionTimeRemainSeconds: options.sessionTimeRemainSeconds ?? null,
      player: {
        speedMps: 50,
        lap: playerLap,
        lapDistPct: playerPct,
        throttle: 1,
        brake: 0,
        steeringAngleRad: 0,
        fuelLiters: options.playerFuelLiters?.(playerCompletedLaps) ?? null,
        incidents: options.playerIncidents?.(sessionTimeSeconds) ?? 0,
      },
      cars: carFrames,
      carLeftRight: null,
    });
  }

  return frames;
}

export interface SessionDriverSpec {
  carIdx: number;
  name: string;
  carNumber?: string | null;
  classId?: number | null;
  className?: string | null;
}

export interface SessionEntrySpec {
  sessionNum: number;
  sessionType: string;
  sessionLaps?: string | null;
  sessionTime?: string | null;
}

export function makeSession(options: {
  sessions: SessionEntrySpec[];
  drivers?: SessionDriverSpec[];
  driverCarIdx?: number | null;
}): SessionInfo {
  const sessions: SessionEntry[] = options.sessions.map((session) => ({
    sessionNum: session.sessionNum,
    sessionType: session.sessionType,
    sessionLaps: session.sessionLaps ?? null,
    sessionTime: session.sessionTime ?? null,
  }));
  const drivers: SessionDriver[] = (options.drivers ?? []).map((driver) => ({
    carIdx: driver.carIdx,
    name: driver.name,
    carNumber: driver.carNumber ?? null,
    classId: driver.classId ?? null,
    className: driver.className ?? null,
  }));
  return {
    raw: "{}",
    driverCarIdx: options.driverCarIdx ?? null,
    sessions,
    drivers,
  };
}

/** Feeds every frame and returns the state after the last one. */
export function run(engine: Engine, frames: readonly Frame[], session?: SessionInfo): EngineState {
  let state: EngineState | undefined;
  for (const frame of frames) {
    state = session === undefined ? engine.update(frame) : engine.update(frame, session);
  }
  if (state === undefined) {
    throw new Error("run() needs at least one frame");
  }
  return state;
}

/** Feeds every frame and returns the state after each one. */
export function runAll(
  engine: Engine,
  frames: readonly Frame[],
  session?: SessionInfo,
): EngineState[] {
  return frames.map((frame) =>
    session === undefined ? engine.update(frame) : engine.update(frame, session),
  );
}

export function lastOf<T>(values: readonly T[]): T {
  const value = values.at(-1);
  if (value === undefined) {
    throw new Error("expected a non-empty array");
  }
  return value;
}
