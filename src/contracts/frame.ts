import { z } from "zod";

/**
 * Telemetry numbers are nullable: the SDK uses -1/NaN/Infinity as sentinels for
 * "unknown", which are not valid JSON. We map every sentinel to `null` so a
 * recording stays valid JSON and replay equality is well defined.
 */
export const telemetryNumber = z.number().finite().nullable();

/**
 * Optional telemetry: absent in recordings written before the field existed.
 * Absence and `null` both mean "unknown"; the engine never guesses.
 */
const optionalTelemetryNumber = telemetryNumber.optional();

export const playerFrameSchema = z.object({
  speedMps: telemetryNumber,
  lap: telemetryNumber,
  lapDistPct: telemetryNumber,
  throttle: telemetryNumber,
  brake: telemetryNumber,
  /** iRacing `SteeringWheelAngle`, in radians (`rad`), signed. */
  steeringAngleRad: telemetryNumber,
  fuelLiters: telemetryNumber,
  /** iRacing `PlayerCarMyIncidentCount`; used to void a lap on new incidents. */
  incidents: optionalTelemetryNumber,
});

export const carFrameSchema = z.object({
  lap: telemetryNumber,
  lapDistPct: telemetryNumber,
  position: telemetryNumber,
  onPitRoad: z.boolean().nullable(),
  trackSurface: telemetryNumber,
  /** iRacing `CarIdxClass`, the car's class id. */
  classId: optionalTelemetryNumber,
  /** iRacing `CarIdxLastLapTime` in seconds (`s`). */
  lastLapTimeSeconds: optionalTelemetryNumber,
  /** iRacing `CarIdxBestLapTime` in seconds (`s`). */
  bestLapTimeSeconds: optionalTelemetryNumber,
});

/** Raw irsdk `CarLeftRight` enum, null when unknown. */
export const carLeftRightSchema = z.number().int().nullable();

export const frameSchema = z.object({
  sessionTimeSeconds: z.number().finite(),
  /** iRacing `SessionNum`; a change means a new session and clears engine state. */
  sessionNum: optionalTelemetryNumber,
  /** iRacing `PlayerCarIdx`, the player's own index into the per-car arrays. */
  playerCarIdx: optionalTelemetryNumber,
  /** Raw iRacing `SessionFlags` (`irsdk_Flags` bitmask); null when unknown. */
  sessionFlags: z.number().int().nullable().optional(),
  /** iRacing `SessionLapsRemainEx`, laps left in a lap-limited session. */
  sessionLapsRemainEx: optionalTelemetryNumber,
  /** iRacing `SessionTimeRemain` in seconds (`s`). */
  sessionTimeRemainSeconds: optionalTelemetryNumber,
  player: playerFrameSchema,
  cars: z.array(carFrameSchema),
  carLeftRight: carLeftRightSchema,
});

export type PlayerFrame = z.infer<typeof playerFrameSchema>;
export type CarFrame = z.infer<typeof carFrameSchema>;
export type CarLeftRight = z.infer<typeof carLeftRightSchema>;
export type Frame = z.infer<typeof frameSchema>;
