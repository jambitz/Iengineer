import type { TelemetryVarList } from "@irsdk-node/types";
import type { Frame } from "@iengineer/contracts";

/**
 * Structural view of irsdk telemetry: every variable is `{ value: ... }` with
 * that variable's array type (`number[]` for most, `boolean[]` for a few such
 * as `CarIdxOnPitRoad`).
 *
 * Keys are constrained to the SDK's own `TelemetryVarList`, so referencing a
 * variable the SDK does not define is a compile error. Source of truth:
 * `@irsdk-node/types` -> `dist/types/telemetry.gen.d.ts`.
 */
export type IrsdkTelemetry = Partial<{
  [K in keyof TelemetryVarList]: { value?: readonly (number | boolean)[] };
}>;

type IrsdkVarName = keyof TelemetryVarList;
type TelemetryValue = number | boolean | undefined;

function scalar(telemetry: IrsdkTelemetry, name: IrsdkVarName): TelemetryValue {
  return telemetry[name]?.value?.[0];
}

/** Finite number, or null. Used where negatives are valid (e.g. steering). */
function finiteOrNull(value: TelemetryValue): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return value;
}

/** Finite and >= 0, else null. The SDK uses -1 for "unknown" on these variables. */
function nonNegativeOrNull(value: TelemetryValue): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return value;
}

/** Real boolean, or a 0/1 number; null when unknown (-1/NaN/missing). */
function boolOrNull(value: TelemetryValue): boolean | null {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value >= 1;
  }
  return null;
}

/**
 * Pure mapping from raw irsdk telemetry to a `Frame`. Missing variables are
 * reported as `null` (unknown), never guessed. `sessionTimeSeconds` is passed
 * separately so this function stays pure and testable.
 */
export function buildFrame(telemetry: IrsdkTelemetry, sessionTimeSeconds: number): Frame {
  const carIdxLap = telemetry.CarIdxLap?.value ?? [];
  const carIdxLapDistPct = telemetry.CarIdxLapDistPct?.value ?? [];
  const carIdxPosition = telemetry.CarIdxPosition?.value ?? [];
  const carIdxOnPitRoad = telemetry.CarIdxOnPitRoad?.value ?? [];
  const carIdxTrackSurface = telemetry.CarIdxTrackSurface?.value ?? [];

  const carCount = Math.max(
    carIdxLap.length,
    carIdxLapDistPct.length,
    carIdxPosition.length,
    carIdxOnPitRoad.length,
    carIdxTrackSurface.length,
  );

  const cars = Array.from({ length: carCount }, (_unused, index) => ({
    lap: nonNegativeOrNull(carIdxLap[index]),
    lapDistPct: nonNegativeOrNull(carIdxLapDistPct[index]),
    position: nonNegativeOrNull(carIdxPosition[index]),
    onPitRoad: boolOrNull(carIdxOnPitRoad[index]),
    // TrackSurface uses -1 for "not in world"; keep other values raw.
    trackSurface: nonNegativeOrNull(carIdxTrackSurface[index]),
  }));

  return {
    sessionTimeSeconds,
    player: {
      speedMps: nonNegativeOrNull(scalar(telemetry, "Speed")),
      lap: nonNegativeOrNull(scalar(telemetry, "Lap")),
      lapDistPct: nonNegativeOrNull(scalar(telemetry, "LapDistPct")),
      throttle: nonNegativeOrNull(scalar(telemetry, "Throttle")),
      brake: nonNegativeOrNull(scalar(telemetry, "Brake")),
      // Steering angle is signed radians, so negatives are meaningful.
      steeringAngleRad: finiteOrNull(scalar(telemetry, "SteeringWheelAngle")),
      fuelLiters: nonNegativeOrNull(scalar(telemetry, "FuelLevel")),
    },
    cars,
    carLeftRight: nonNegativeOrNull(scalar(telemetry, "CarLeftRight")),
  };
}
