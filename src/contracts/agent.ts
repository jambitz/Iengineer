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
  session: z.string(),
  yourIncidents: engineMetricResultSchema,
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

const fieldDriverSchema = z.object({
  carNumber: z.string().nullable(),
  name: z.string().optional(),
  isYou: z.boolean(),
  position: z.number().int().nullable(),
  classPosition: z.number().int().nullable(),
  lastLap: z.string().nullable(),
  bestLap: z.string().nullable(),
  averageLap: z.string().nullable(),
  cleanLaps: z.number().int(),
  gapSeconds: z.number().nullable(),
  relative: z.enum(["ahead_of_you", "behind_you"]).nullable(),
  lapsApart: z.number().int().nullable(),
  inPits: z.boolean(),
  offTrack: z.boolean(),
});

const onTrackSchema = z.union([
  fieldDriverSchema.extend({
    trackGapSeconds: z.number().nullable(),
    lapDifference: z.number().int().nullable(),
  }),
  z.object({ unknown: z.string() }),
]);

export const getFieldResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), session: z.string(), dataAgeMs: z.number(),
    onTrack: z.object({ carInFrontOfYou: onTrackSchema, carBehindYou: onTrackSchema }),
    drivers: z.array(fieldDriverSchema) }),
  z.object({ status: z.literal("unknown"), session: z.string(), dataAgeMs: z.number(), reason: z.string() }),
]);

export const getTrackInfoResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ok"),
    displayName: z.string().nullable(),
    configName: z.string().nullable(),
    length: z.string().nullable(),
    city: z.string().nullable(),
    country: z.string().nullable(),
    numTurns: z.number().int().nullable(),
    pitSpeedLimit: z.string().nullable(),
    trackType: z.string().nullable(),
    direction: z.string().nullable(),
    dataAgeMs: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal("unknown"),
    reason: z.string(),
    dataAgeMs: z.number().int().nonnegative(),
  }),
]);

export type EngineMetricResult = z.infer<typeof engineMetricResultSchema>;
