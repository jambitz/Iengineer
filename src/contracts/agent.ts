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

export const getCatchEstimateResultSchema = z.object({
  ahead: z.object({
    closingRateSecondsPerLap: engineMetricResultSchema,
    lapsToCatch: engineMetricResultSchema,
  }),
  behind: z.object({
    closingRateSecondsPerLap: engineMetricResultSchema,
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

export type EngineMetricResult = z.infer<typeof engineMetricResultSchema>;
