import type { Estimate, EngineState, LapsToCatch, PaceConfidence } from "../engine";
import {
  engineMetricResultSchema,
  getCatchEstimateResultSchema,
  getFieldResultSchema,
  getFuelResultSchema,
  getGapsResultSchema,
  getPaceResultSchema,
  getRaceSnapshotResultSchema,
  getRaceStatusResultSchema,
  getTrackInfoResultSchema,
  type EngineMetricResult,
} from "../contracts/agent";
import type { TrackInfo } from "../contracts/telemetry-source";
import { z } from "zod";

export const emptyToolInputSchema = z.object({}).strict();
export const emptyToolParametersJsonSchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

export interface RaceTool {
  name: string;
  description: string;
  inputSchema: typeof emptyToolInputSchema;
  parametersJsonSchema: typeof emptyToolParametersJsonSchema;
  outputSchema: z.ZodType<unknown>;
  execute(input: unknown): unknown;
}

function metric<T>(
  estimate: Estimate<T>,
  units: string,
  dataAgeMs: number,
  confidence: PaceConfidence | null = null,
  mapValue: (value: T) => unknown = (value) => value,
): EngineMetricResult {
  if (estimate.status === "unknown") {
    return engineMetricResultSchema.parse({
      status: "unknown",
      reason: estimate.reason,
      units,
      dataAgeMs,
    });
  }
  return engineMetricResultSchema.parse({
    status: "ok",
    value: mapValue(estimate.value),
    units,
    confidence,
    sampleCount: estimate.sampleCount,
    dataAgeMs,
  });
}

function createTool(
  name: string,
  description: string,
  outputSchema: z.ZodType<unknown>,
  read: () => unknown,
): RaceTool {
  return {
    name,
    description,
    inputSchema: emptyToolInputSchema,
    parametersJsonSchema: emptyToolParametersJsonSchema,
    outputSchema,
    execute(input: unknown): unknown {
      emptyToolInputSchema.parse(input);
      return outputSchema.parse(read());
    },
  };
}

export function createRaceTools(
  state: EngineState,
  snapshotAgeMs: number,
): RaceTool[] {
  if (!Number.isSafeInteger(snapshotAgeMs) || snapshotAgeMs < 0) {
    throw new RangeError("snapshot age must be a nonnegative integer");
  }

  const toolSpecs: RaceTool[] = [
    createTool(
      "get_gaps",
      "Get the player’s measured gap to the adjacent same-class cars ahead and behind.",
      getGapsResultSchema,
      () => ({
        ahead: metric(state.gapAhead, "seconds", snapshotAgeMs),
        behind: metric(state.gapBehind, "seconds", snapshotAgeMs),
      }),
    ),
    createTool(
      "get_pace",
      "Get the player’s median clean-lap pace and its confidence.",
      getPaceResultSchema,
      () => ({
        paceSecondsPerLap: metric(
          state.paceSecondsPerLap,
          "seconds per lap",
          snapshotAgeMs,
          state.paceConfidence,
        ),
      }),
    ),
    createTool(
      "get_catch_estimate",
      "Get who is gaining on whom and laps-to-catch estimates ahead and behind.",
      getCatchEstimateResultSchema,
      () => ({
        ahead: catchSide(state, "ahead", snapshotAgeMs),
        behind: catchSide(state, "behind", snapshotAgeMs),
      }),
    ),
    createTool(
      "get_fuel",
      "Get estimated fuel use per lap and laps of fuel remaining.",
      getFuelResultSchema,
      () => ({
        fuelPerLap: metric(state.fuelPerLap, "liters per lap", snapshotAgeMs),
        lapsOfFuel: metric(state.lapsOfFuel, "laps", snapshotAgeMs),
      }),
    ),
    createTool(
      "get_race_status",
      "Get race laps remaining, the player’s class position, and fastest laps.",
      getRaceStatusResultSchema,
      () => ({
        lapsRemaining: metric(
          state.lapsRemaining,
          "laps",
          snapshotAgeMs,
          state.lapsRemaining.status === "ok"
            ? state.lapsRemaining.value.confidence ?? null
            : null,
        ),
        position: positionMetric(state, snapshotAgeMs),
        fastestLap: metric(
          state.fastestLap,
          "seconds",
          snapshotAgeMs,
          null,
          (value) => ({
            overall: value.overall && {
              carNumber: value.overall.carNumber,
              lapTimeSeconds: value.overall.lapTimeSeconds,
            },
            inPlayerClass: value.inPlayerClass && {
              carNumber: value.inPlayerClass.carNumber,
              lapTimeSeconds: value.inPlayerClass.lapTimeSeconds,
            },
          }),
        ),
      }),
    ),
  ];

  return toolSpecs;
}

/** Gaps below this change per lap are reported as stable. */
const STABLE_SECONDS_PER_LAP = 0.1;

function round(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

/** `rate` is positive when the chasing car gains. */
function trendValue(rate: number, direction: "ahead" | "behind") {
  const trend =
    Math.abs(rate) < STABLE_SECONDS_PER_LAP
      ? "stable"
      : direction === "ahead"
        ? rate > 0 ? "you_are_catching" : "car_ahead_pulling_away"
        : rate > 0 ? "car_behind_catching_you" : "you_are_pulling_away";
  return { trend, secondsPerLap: Math.abs(rate) };
}

function catchSide(state: EngineState, direction: "ahead" | "behind", dataAgeMs: number) {
  const ahead = direction === "ahead";
  const rate = ahead ? state.closingRateSecondsPerLap : state.closingRateBehindSecondsPerLap;
  const laps = ahead ? state.lapsToCatch : state.lapsToCatchBehind;
  const trend = catchMetric(rate, "seconds per lap", dataAgeMs, direction);
  return {
    trend:
      trend.status === "ok"
        ? { ...trend, value: trendValue(trend.value as number, direction) }
        : trend,
    lapsToCatch: catchMetric(
      laps,
      "laps",
      dataAgeMs,
      direction,
      laps.status === "ok" ? laps.value.confidence : null,
    ),
  };
}

function snapshotSide(state: EngineState, direction: "ahead" | "behind", dataAgeMs: number) {
  const ahead = direction === "ahead";
  const side = catchSide(state, direction, dataAgeMs);
  const trend = side.trend;
  return {
    gap: metric(
      ahead ? state.gapAhead : state.gapBehind,
      "seconds",
      dataAgeMs,
      null,
      ({ gapSeconds, lapsApart }) => ({ seconds: round(gapSeconds, 1), lapsApart }),
    ),
    battle: metric(ahead ? state.battleAhead : state.battleBehind, "boolean", dataAgeMs),
    trend:
      trend.status === "ok"
        ? {
            ...trend,
            value: {
              ...(trend.value as ReturnType<typeof trendValue>),
              secondsPerLap: round((trend.value as ReturnType<typeof trendValue>).secondsPerLap, 1),
            },
          }
        : trend,
    lapsToCatch:
      side.lapsToCatch.status === "ok"
        ? { ...side.lapsToCatch, value: roundedCatch(side.lapsToCatch.value) }
        : side.lapsToCatch,
  };
}

function roundedCatch(value: unknown): unknown {
  const estimate = value as LapsToCatch;
  return estimate.closing
    ? { closing: true, laps: round(estimate.laps, 1), beforeFinish: estimate.beforeFinish }
    : { closing: false };
}

export interface ToolOptions {
  /** Driver names leave the machine only when this is on. */
  includeDriverNames?: boolean;
  /** Optional track metadata from `SessionInfo.trackInfo`. */
  trackInfo?: TrackInfo;
}

/** `92.44` -> `1:32.4`, `58.21` -> `58.2`. */
export function formatLapTime(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  const minutes = Math.floor(tenths / 600);
  const rest = ((tenths % 600) / 10).toFixed(1);
  return minutes === 0 ? rest : `${minutes}:${rest.padStart(4, "0")}`;
}

function formatOptionalLap(seconds: number | null): string | null {
  return seconds === null ? null : formatLapTime(seconds);
}

function fieldResult(state: EngineState, dataAgeMs: number, includeNames: boolean) {
  const session = state.sessionKind ?? "unknown";
  if (state.field.status !== "ok") {
    return { status: "unknown", session, dataAgeMs, reason: state.field.reason };
  }
  const drivers = state.field.value;
  const describe = (driver: (typeof drivers)[number]) => ({
      carNumber: driver.carNumber,
      ...(includeNames && driver.name !== null ? { name: driver.name } : {}),
      isYou: driver.isPlayer,
      position: driver.position,
      classPosition: driver.classPosition,
      lastLap: formatOptionalLap(driver.lastLapSeconds),
      bestLap: formatOptionalLap(driver.bestLapSeconds),
      averageLap: formatOptionalLap(driver.averageLapSeconds),
      cleanLaps: driver.cleanLapCount,
      gapSeconds:
        driver.gapToPlayerSeconds === null ? null : round(Math.abs(driver.gapToPlayerSeconds), 1),
      relative:
        driver.gapToPlayerSeconds === null
          ? null
          : driver.gapToPlayerSeconds > 0 ? "ahead_of_you" : "behind_you",
      lapsApart: driver.lapsApart,
      inPits: driver.onPitRoad,
      offTrack: driver.offTrack,
  });
  const onTrack = (estimate: EngineState["carInFrontOnTrack"]) => {
    if (estimate.status !== "ok") return { unknown: estimate.reason };
    const { carIdx, gapSeconds, lapDifference } = estimate.value;
    const driver = drivers.find((candidate) => candidate.carIdx === carIdx);
    if (driver === undefined) return { unknown: "that driver is not in the session list" };
    return {
      ...describe(driver),
      trackGapSeconds: gapSeconds === null ? null : round(gapSeconds, 1),
      lapDifference,
    };
  };
  return {
    status: "ok",
    session,
    dataAgeMs,
    onTrack: {
      carInFrontOfYou: onTrack(state.carInFrontOnTrack),
      carBehindYou: onTrack(state.carBehindOnTrack),
    },
    drivers: drivers.map(describe),
  };
}

/** Once the flag is out, the snapshot reports the finishing position. */
function finishedPosition(state: EngineState, dataAgeMs: number) {
  if (state.playerFinishPosition == null) return {};
  return {
    position: {
      status: "ok" as const,
      value: state.playerFinishPosition,
      units: "finishing position in class",
      confidence: null,
      sampleCount: 1,
      dataAgeMs,
    },
  };
}

export function createSnapshotTools(
  state: EngineState,
  snapshotAgeMs: number,
  { includeDriverNames = false, trackInfo }: ToolOptions = {},
): RaceTool[] {
  const age = snapshotAgeMs;
  const status = createRaceTools(state, age)
    .find((tool) => tool.name === "get_race_status")!
    .execute({}) as z.infer<typeof getRaceStatusResultSchema>;
  return [
    createTool(
      "get_race_snapshot",
      "Get everything known about the race right now: position, laps left, cars ahead and behind, pace, fuel and fastest lap.",
      getRaceSnapshotResultSchema,
      () => ({
        ...status,
        ...finishedPosition(state, age),
        fastestLap: metric(state.fastestLap, "lap time", age, null, ({ overall, inPlayerClass }) => {
          const holder = (entry: typeof overall) =>
            entry && {
              carNumber: entry.carNumber,
              lapTime: formatLapTime(entry.lapTimeSeconds),
              ...(includeDriverNames && entry.driverName ? { name: entry.driverName } : {}),
            };
          return { overall: holder(overall), inPlayerClass: holder(inPlayerClass) };
        }),
        session: state.sessionKind ?? "unknown",
        yourIncidents: metric(state.playerIncidents, "incident points", age),
        carAhead: snapshotSide(state, "ahead", age),
        carBehind: snapshotSide(state, "behind", age),
        pace: metric(state.paceSecondsPerLap, "lap time", age, state.paceConfidence, formatLapTime),
        paceDrop: metric(state.paceDrop, "seconds per lap", age, null, (value) => ({
          slowerBySeconds: round(
            Math.max(0, value.lastHalfMedianSeconds - value.firstHalfMedianSeconds),
            1,
          ),
          warned: value.warningCount > 0,
          cause: "not measured; possibly tyre wear",
        })),
        fuelPerLap: metric(state.fuelPerLap, "liters per lap", age, null, (value) => round(value, 2)),
        lapsOfFuel: metric(state.lapsOfFuel, "laps", age, null, (value) => round(value, 1)),
      }),
    ),
    createTool(
      "get_field",
      "Get every driver in the session: car number, position, last, best and average lap, gap to you, pits and off track, plus the cars physically in front of and behind you on the road. Use it for questions about a specific driver or the car in front or behind.",
      getFieldResultSchema,
      () => fieldResult(state, age, includeDriverNames),
    ),
    createTool(
      "get_track_info",
      "Get track metadata from iRacing: name, configuration, length, location, number of turns, pit speed limit, type, and direction.",
      getTrackInfoResultSchema,
      () => {
        if (trackInfo === undefined) {
          return {
            status: "unknown",
            reason: "track info is not available in this session",
            dataAgeMs: age,
          };
        }
        return {
          status: "ok",
          ...trackInfo,
          dataAgeMs: age,
        };
      },
    ),
  ];
}

export interface LiveRaceSnapshot {
  state: EngineState;
  dataAgeMs: number;
  trackInfo?: TrackInfo;
}

const UNKNOWN_TELEMETRY_RESPONSE = {
  status: "unknown",
  reason: "no telemetry received yet",
} as const;

export function createLiveRaceTools(
  getSnapshot: () => LiveRaceSnapshot | undefined,
  options: ToolOptions = {},
): RaceTool[] {
  return createSnapshotTools(unknownState(), 0, options).map((template) => ({
    ...template,
    execute(input: unknown): unknown {
      emptyToolInputSchema.parse(input);
      const snapshot = getSnapshot();
      if (snapshot === undefined) return UNKNOWN_TELEMETRY_RESPONSE;
      const mergedOptions: ToolOptions = {
        ...options,
        ...(snapshot.trackInfo === undefined ? {} : { trackInfo: snapshot.trackInfo }),
      };
      return createSnapshotTools(snapshot.state, snapshot.dataAgeMs, mergedOptions)
        .find((tool) => tool.name === template.name)!
        .execute(input);
    },
  }));
}

/** Only used to read the tool's declaration before any telemetry arrives. */
function unknownState(): EngineState {
  const unknown = { status: "unknown", reason: "no telemetry received yet" };
  return new Proxy({} as EngineState, { get: () => unknown });
}

function catchMetric<T>(
  estimate: Estimate<T>,
  units: string,
  dataAgeMs: number,
  direction: "ahead" | "behind",
  confidence: PaceConfidence | null = null,
): EngineMetricResult {
  const result = metric(estimate, units, dataAgeMs, confidence);
  if (result.status === "ok") {
    return result;
  }
  if (result.reason.startsWith("fewer than") && result.reason.includes("for you")) {
    return result;
  }
  const safeReasons = new Set([
    "gaps are race-only",
    "no car ahead",
    "no car behind",
    "adjacent car is on pit road",
    "adjacent car is not in the world",
    "no progress history yet",
    "gap is outside the recorded history window",
  ]);
  return {
    ...result,
    reason: safeReasons.has(result.reason)
      ? result.reason
      : `catch estimate unavailable for the car ${direction}`,
  };
}

function positionMetric(
  state: EngineState,
  snapshotAgeMs: number,
): EngineMetricResult {
  if (state.order.status === "unknown") {
    return metric(state.order, "position", snapshotAgeMs);
  }
  const playerIndex = state.order.value.findIndex((entry) => entry.isPlayer);
  if (playerIndex < 0) {
    return engineMetricResultSchema.parse({
      status: "unknown",
      reason: "player position is not available in the class order",
      units: "position",
      dataAgeMs: snapshotAgeMs,
    });
  }
  const player = state.order.value[playerIndex];
  if (player === undefined) {
    throw new Error("player position index was not present in class order");
  }
  return metric(
    {
      status: "ok",
      value: {
        position: playerIndex + 1,
        carNumber: player.carNumber,
      },
      sampleCount: state.order.sampleCount,
    },
    "position",
    snapshotAgeMs,
  );
}
