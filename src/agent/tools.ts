import type { Estimate, EngineState, PaceConfidence } from "../engine";
import {
  engineMetricResultSchema,
  getCatchEstimateResultSchema,
  getFuelResultSchema,
  getGapsResultSchema,
  getPaceResultSchema,
  getRaceStatusResultSchema,
  type EngineMetricResult,
} from "../contracts/agent";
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
      "Get closing rates and laps-to-catch estimates ahead and behind.",
      getCatchEstimateResultSchema,
      () => ({
        ahead: {
          closingRateSecondsPerLap: catchMetric(
            state.closingRateSecondsPerLap,
            "seconds per lap",
            snapshotAgeMs,
            "ahead",
          ),
          lapsToCatch: catchMetric(
            state.lapsToCatch,
            "laps",
            snapshotAgeMs,
            "ahead",
            state.lapsToCatch.status === "ok"
              ? state.lapsToCatch.value.confidence
              : null,
          ),
        },
        behind: {
          closingRateSecondsPerLap: catchMetric(
            state.closingRateBehindSecondsPerLap,
            "seconds per lap",
            snapshotAgeMs,
            "behind",
          ),
          lapsToCatch: catchMetric(
            state.lapsToCatchBehind,
            "laps",
            snapshotAgeMs,
            "behind",
            state.lapsToCatchBehind.status === "ok"
              ? state.lapsToCatchBehind.value.confidence
              : null,
          ),
        },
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

export interface LiveRaceSnapshot {
  state: EngineState;
  dataAgeMs: number;
}

const UNKNOWN_TELEMETRY_RESPONSE = {
  status: "unknown",
  reason: "no telemetry received yet",
} as const;

export function createLiveRaceTools(
  getSnapshot: () => LiveRaceSnapshot | undefined,
): RaceTool[] {
  const placeholderState = {
    gapAhead: { status: "unknown", reason: "placeholder" },
    gapBehind: { status: "unknown", reason: "placeholder" },
    paceSecondsPerLap: { status: "unknown", reason: "placeholder" },
    paceConfidence: "low",
    closingRateSecondsPerLap: { status: "unknown", reason: "placeholder" },
    lapsToCatch: { status: "unknown", reason: "placeholder" },
    closingRateBehindSecondsPerLap: { status: "unknown", reason: "placeholder" },
    lapsToCatchBehind: { status: "unknown", reason: "placeholder" },
    fuelPerLap: { status: "unknown", reason: "placeholder" },
    lapsOfFuel: { status: "unknown", reason: "placeholder" },
    lapsRemaining: { status: "unknown", reason: "placeholder" },
    order: { status: "unknown", reason: "placeholder" },
    fastestLap: { status: "unknown", reason: "placeholder" },
  } as EngineState;

  return createRaceTools(placeholderState, 0).map((template) => ({
    name: template.name,
    description: template.description,
    inputSchema: template.inputSchema,
    parametersJsonSchema: template.parametersJsonSchema,
    outputSchema: template.outputSchema,
    execute(input: unknown): unknown {
      emptyToolInputSchema.parse(input);
      const snapshot = getSnapshot();
      if (snapshot === undefined) {
        return UNKNOWN_TELEMETRY_RESPONSE;
      }
      const liveTool = createRaceTools(snapshot.state, snapshot.dataAgeMs).find(
        (tool) => tool.name === template.name,
      );
      if (liveTool === undefined) {
        return { status: "unknown", reason: `unknown tool: ${template.name}` };
      }
      return liveTool.execute(input);
    },
  }));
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
