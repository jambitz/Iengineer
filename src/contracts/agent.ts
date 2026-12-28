import { z } from "zod";

export const metricConfidenceSchema = z.enum(["low", "normal"]).nullable();

export const engineMetricResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    value: z.unknown(),
    units: z.string(),
    confidence: metricConfidenceSchema,
    sampleCount: z.number().int().nonnegative(),
    dataAgeMs: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal("unknown"),
    reason: z.string(),
    units: z.string(),
    dataAgeMs: z.number().int().nonnegative(),
  }),
]);

export const getGapsResultSchema = z.object({
  ahead: engineMetricResultSchema,
  behind: engineMetricResultSchema,
});

export const getPaceResultSchema = z.object({
  paceSecondsPerLap: engineMetricResultSchema,
});

/** Direction is spelled out so the model never reads it from a sign. */
export const trendSchema = z.enum([
  "you_are_catching",
  "car_ahead_pulling_away",
  "car_behind_catching_you",
  "you_are_pulling_away",
  "stable",
]);

export const getCatchEstimateResultSchema = z.object({
  ahead: z.object({
    trend: engineMetricResultSchema,
    lapsToCatch: engineMetricResultSchema,
  }),
  behind: z.object({
    trend: engineMetricResultSchema,
    lapsToCatch: engineMetricResultSchema,
  }),
});

export const getFuelResultSchema = z.object({
  fuelPerLap: engineMetricResultSchema,
  lapsOfFuel: engineMetricResultSchema,
});

export const getRaceStatusResultSchema = z.object({
  lapsRemaining: engineMetricResultSchema,
  position: engineMetricResultSchema,
  fastestLap: engineMetricResultSchema,
});

const snapshotSideSchema = z.object({
  gap: engineMetricResultSchema,
  battle: engineMetricResultSchema,
  trend: engineMetricResultSchema,
  lapsToCatch: engineMetricResultSchema,
});

export const getRaceSnapshotResultSchema = z.object({
  position: engineMetricResultSchema,
  lapsRemaining: engineMetricResultSchema,
  carAhead: snapshotSideSchema,
  carBehind: snapshotSideSchema,
  pace: engineMetricResultSchema,
  paceDrop: engineMetricResultSchema,
  fuelPerLap: engineMetricResultSchema,
  lapsOfFuel: engineMetricResultSchema,
  fastestLap: engineMetricResultSchema,
});

export type EngineMetricResult = z.infer<typeof engineMetricResultSchema>;
