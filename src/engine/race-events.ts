import { SESSION_FLAGS_CHECKERED, type Frame } from "../contracts";
import type { DriverSummary, EngineState } from "./engine";

export type RaceEventType =
  | "race-start"
  | "fastest-lap"
  | "position-gained"
  | "position-lost"
  | "podium-in-reach"
  | "car-ahead-off-track"
  | "rival-pitting"
  | "finish";

export interface EventDriver {
  carNumber: string | null;
  name: string | null;
}

export interface RaceEvent {
  type: RaceEventType;
  /** Lower is more important. */
  priority: number;
  facts: Record<string, string | number | boolean | null | EventDriver>;
}

const STABLE_POSITION_SECONDS = 3;
const PODIUM_GAP_SECONDS = 3;
const OFF_TRACK_GAP_SECONDS = 5;
const OFF_TRACK_REPEAT_SECONDS = 60;

const who = (driver: DriverSummary | undefined): EventDriver => ({
  carNumber: driver?.carNumber ?? null,
  name: driver?.name ?? null,
});

/** Turns consecutive engine states into events worth a radio call. Race only. */
export class RaceEventDetector {
  private sessionNum: number | null | undefined;
  private lastTime = 0;
  private completedLaps = 0;
  private startPosition: number | undefined;
  private announcedPosition: number | undefined;
  private candidate: { position: number; since: number } | undefined;
  private fastestKey: string | undefined;
  private podiumAnnounced = false;
  private finished = false;
  private readonly offTrackAt = new Map<number, number>();
  private readonly pitState = new Map<number, boolean>();

  update(frame: Frame, state: EngineState): RaceEvent[] {
    const time = frame.sessionTimeSeconds;
    if (frame.sessionNum !== this.sessionNum || time < this.lastTime) this.reset(frame);
    this.lastTime = time;
    if (state.sessionKind !== "race" || state.field.status !== "ok" || this.finished) return [];
    const drivers = state.field.value;
    const player = drivers.find((driver) => driver.isPlayer);
    if (player?.classPosition == null) return [];
    const position = player.classPosition;
    const rivals = drivers.filter((driver) => !driver.isPlayer);
    const atPosition = (value: number) => rivals.find((driver) => driver.classPosition === value);
    const events: RaceEvent[] = [];
    if (state.completedLap !== null) this.completedLaps += 1;

    if (this.startPosition === undefined && this.completedLaps === 0 && (frame.player.speedMps ?? 0) > 5) {
      this.startPosition = position;
      events.push({
        type: "race-start",
        priority: 2,
        facts: { gridPosition: position, carsInSession: drivers.length },
      });
    }

    const checkered = ((frame.sessionFlags ?? 0) & SESSION_FLAGS_CHECKERED) !== 0;
    if (checkered && state.completedLap !== null) {
      this.finished = true;
      const fastest = state.fastestLap.status === "ok" ? state.fastestLap.value.overall : null;
      return [{
        type: "finish",
        priority: 1,
        facts: {
          finishPosition: position,
          won: position === 1,
          gridPosition: this.startPosition ?? null,
          positionsGained: this.startPosition === undefined ? null : this.startPosition - position,
          yourBestLapSeconds: player.bestLapSeconds,
          yourAverageCleanLapSeconds: player.averageLapSeconds,
          cleanLaps: player.cleanLapCount,
          incidentPoints: state.playerIncidents.status === "ok" ? state.playerIncidents.value : null,
          fastestLapSeconds: fastest?.lapTimeSeconds ?? null,
          fastestLapBy: fastest === null ? null : { carNumber: fastest.carNumber, name: fastest.driverName },
        },
      }];
    }

    if (state.fastestLap.status === "ok" && state.fastestLap.value.overall !== null) {
      const fastest = state.fastestLap.value.overall;
      const key = `${fastest.carNumber}:${fastest.lapTimeSeconds}`;
      if (key !== this.fastestKey && this.completedLaps >= 2) {
        events.push({
          type: "fastest-lap",
          priority: 3,
          facts: {
            driver: { carNumber: fastest.carNumber, name: fastest.driverName },
            lapTimeSeconds: fastest.lapTimeSeconds,
            isYou: fastest.carNumber === player.carNumber,
          },
        });
        this.fastestKey = key;
      }
    }

    // The opening lap is too chaotic to narrate position by position.
    if (this.completedLaps >= 1) {
      if (this.candidate?.position !== position) this.candidate = { position, since: time };
      if (time - this.candidate.since >= STABLE_POSITION_SECONDS) {
        const previous = this.announcedPosition;
        this.announcedPosition = position;
        if (previous !== undefined && previous !== position) {
          const gained = position < previous;
          events.push({
            type: gained ? "position-gained" : "position-lost",
            priority: 2,
            facts: {
              position,
              ...(gained
                ? { nowBehindYou: who(atPosition(position + 1)), onPodium: position <= 3 }
                : { nowAheadOfYou: who(atPosition(position - 1)) }),
            },
          });
        }
      }

      const third = atPosition(3);
      if (
        !this.podiumAnnounced && position === 4 && third?.gapToPlayerSeconds != null &&
        Math.abs(third.gapToPlayerSeconds) <= PODIUM_GAP_SECONDS
      ) {
        this.podiumAnnounced = true;
        events.push({
          type: "podium-in-reach",
          priority: 2,
          facts: { thirdPlace: who(third), gapSeconds: Math.abs(third.gapToPlayerSeconds) },
        });
      }
    }

    if (state.carInFrontOnTrack.status === "ok") {
      const { carIdx, gapSeconds } = state.carInFrontOnTrack.value;
      const car = drivers.find((driver) => driver.carIdx === carIdx);
      const last = this.offTrackAt.get(carIdx) ?? -Infinity;
      if (
        car?.offTrack === true && gapSeconds !== null && gapSeconds <= OFF_TRACK_GAP_SECONDS &&
        time - last >= OFF_TRACK_REPEAT_SECONDS
      ) {
        this.offTrackAt.set(carIdx, time);
        events.push({ type: "car-ahead-off-track", priority: 2, facts: { driver: who(car) } });
      }
    }

    for (const rival of rivals) {
      const before = this.pitState.get(rival.carIdx);
      this.pitState.set(rival.carIdx, rival.onPitRoad);
      const neighbour = rival.classPosition !== null && Math.abs(rival.classPosition - position) === 1;
      if (before === false && rival.onPitRoad && neighbour) {
        events.push({
          type: "rival-pitting",
          priority: 3,
          facts: { driver: who(rival), position: rival.classPosition },
        });
      }
    }
    return events;
  }

  private reset(frame: Frame): void {
    this.sessionNum = frame.sessionNum;
    this.completedLaps = 0;
    this.startPosition = undefined;
    this.announcedPosition = undefined;
    this.candidate = undefined;
    this.fastestKey = undefined;
    this.podiumAnnounced = false;
    this.finished = false;
    this.offTrackAt.clear();
    this.pitState.clear();
  }
}
