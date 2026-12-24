import { z } from "zod";

/**
 * Telemetry numbers are nullable: the SDK uses -1/NaN/Infinity as sentinels for
 * "unknown", which are not valid JSON. We map every sentinel to `null` so a
 * recording stays valid JSON and replay equality is well defined.
 */
export const telemetryNumber = z.number().finite().nullable();

export const playerFrameSchema = z.object({
  speedMps: telemetryNumber,
  lap: telemetryNumber,
  lapDistPct: telemetryNumber,
  throttle: telemetryNumber,
  brake: telemetryNumber,
  /** iRacing `SteeringWheelAngle`, in radians (`rad`), signed. */
  steeringAngleRad: telemetryNumber,
  fuelLiters: telemetryNumber,
});

export const carFrameSchema = z.object({
  lap: telemetryNumber,
  lapDistPct: telemetryNumber,
  position: telemetryNumber,
  onPitRoad: z.boolean().nullable(),
  trackSurface: telemetryNumber,
});

/** Raw irsdk `CarLeftRight` enum, null when unknown. */
export const carLeftRightSchema = z.number().int().nullable();

export const frameSchema = z.object({
  sessionTimeSeconds: z.number().finite(),
  player: playerFrameSchema,
  cars: z.array(carFrameSchema),
  carLeftRight: carLeftRightSchema,
});

export type PlayerFrame = z.infer<typeof playerFrameSchema>;
export type CarFrame = z.infer<typeof carFrameSchema>;
export type CarLeftRight = z.infer<typeof carLeftRightSchema>;
export type Frame = z.infer<typeof frameSchema>;
