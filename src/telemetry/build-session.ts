import type {
  Driver,
  DriverInfo,
  SessionInfo as IrsdkSessionInfo,
  SessionList,
  WeekendInfo,
} from "@irsdk-node/types";
import type { SessionDriver, SessionEntry, SessionInfo, TrackInfo } from "../contracts";

type IrsdkDriver = Pick<
  Driver,
  "CarIdx" | "UserName" | "CarNumber" | "CarClassID" | "CarClassShortName"
>;
type IrsdkSession = Pick<
  IrsdkSessionInfo,
  "SessionNum" | "SessionType" | "SessionLaps" | "SessionTime"
>;

/**
 * Structural view of the irsdk session YAML. `getSessionData()` already returns a
 * parsed object (the SDK parses the YAML), so nothing needs a YAML dependency.
 * Keys are constrained to the SDK's own `SessionData` sub-types, so referencing
 * a field the SDK does not define is a compile error. Source of truth:
 * `@irsdk-node/types` -> `dist/types/{session-yaml,session-info,driver-info}.d.ts`.
 */
export interface IrsdkSessionData {
  WeekendInfo?: Partial<
    Pick<
      WeekendInfo,
      | "TrackDisplayName"
      | "TrackConfigName"
      | "TrackLength"
      | "TrackCity"
      | "TrackCountry"
      | "TrackNumTurns"
      | "TrackPitSpeedLimit"
      | "TrackType"
      | "TrackDirection"
    >
  >;
  DriverInfo?: Partial<Pick<DriverInfo, "DriverCarIdx">> & {
    readonly Drivers?: readonly IrsdkDriver[];
  };
  SessionInfo?: Partial<SessionList> & {
    readonly Sessions?: readonly IrsdkSession[];
  };
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Maps the parsed session YAML into the contract's `SessionInfo`: the session
 * list (so the engine can resolve `SessionNum` to a type mid-recording) and the
 * drivers with their names and classes. Missing or malformed entries are dropped
 * rather than guessed.
 */
export function buildSession(sessionData: unknown): SessionInfo {
  const data = (sessionData ?? {}) as IrsdkSessionData;

  const sessions: SessionEntry[] = [];
  for (const session of data.SessionInfo?.Sessions ?? []) {
    const sessionNum = intOrNull(session.SessionNum);
    if (sessionNum === null || typeof session.SessionType !== "string") {
      continue;
    }
    sessions.push({
      sessionNum,
      sessionType: session.SessionType,
      sessionLaps: stringOrNull(session.SessionLaps),
      sessionTime: stringOrNull(session.SessionTime),
    });
  }

  const drivers: SessionDriver[] = [];
  for (const driver of data.DriverInfo?.Drivers ?? []) {
    const carIdx = intOrNull(driver.CarIdx);
    if (carIdx === null || typeof driver.UserName !== "string") {
      continue;
    }
    drivers.push({
      carIdx,
      name: driver.UserName,
      carNumber: stringOrNull(driver.CarNumber),
      classId: intOrNull(driver.CarClassID),
      className: stringOrNull(driver.CarClassShortName),
    });
  }

  const weekend = data.WeekendInfo;
  const trackInfo: TrackInfo | undefined =
    weekend === undefined
      ? undefined
      : {
          displayName: stringOrNull(weekend.TrackDisplayName),
          configName: stringOrNull(weekend.TrackConfigName),
          length: stringOrNull(weekend.TrackLength),
          city: stringOrNull(weekend.TrackCity),
          country: stringOrNull(weekend.TrackCountry),
          numTurns: intOrNull(weekend.TrackNumTurns),
          pitSpeedLimit: stringOrNull(weekend.TrackPitSpeedLimit),
          trackType: stringOrNull(weekend.TrackType),
          direction: stringOrNull(weekend.TrackDirection),
        };

  return {
    raw: JSON.stringify(sessionData ?? null),
    driverCarIdx: intOrNull(data.DriverInfo?.DriverCarIdx),
    sessions,
    drivers,
    ...(trackInfo === undefined ? {} : { trackInfo }),
  };
}
