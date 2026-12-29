import { z } from "zod";
import type { Frame } from "./frame";

/** One driver from the session YAML (`DriverInfo.Drivers`). */
export const sessionDriverSchema = z.object({
  carIdx: z.number().int(),
  name: z.string(),
  /** `CarNumber`, or null when the YAML omits it. */
  carNumber: z.string().nullable().optional(),
  /** `CarClassID`, or null when the YAML omits it. */
  classId: z.number().int().nullable(),
  /** `CarClassShortName`, or null when the YAML omits it. */
  className: z.string().nullable(),
});

/** One session in the weekend (`SessionInfo.Sessions`). */
export const sessionEntrySchema = z.object({
  sessionNum: z.number().int(),
  /** `SessionType`, e.g. "Practice", "Qualify" or "Race". */
  sessionType: z.string(),
  /** Raw `SessionLaps`: a lap count as text, "unlimited", or null. */
  sessionLaps: z.string().nullable(),
  /** Raw `SessionTime` in seconds as text, "unlimited", or null. */
  sessionTime: z.string().nullable(),
});

export const trackInfoSchema = z.object({
  displayName: z.string().nullable(),
  configName: z.string().nullable(),
  length: z.string().nullable(),
  city: z.string().nullable(),
  country: z.string().nullable(),
  numTurns: z.number().int().nullable(),
  pitSpeedLimit: z.string().nullable(),
  trackType: z.string().nullable(),
  direction: z.string().nullable(),
});

export const sessionInfoSchema = z.object({
  raw: z.string(),
  /** `DriverInfo.DriverCarIdx`, the player's own car index. */
  driverCarIdx: z.number().int().nullable().optional(),
  /** One entry per session in the weekend; absent in pre-Spec-002 recordings. */
  sessions: z.array(sessionEntrySchema).optional(),
  /** Every driver with a name and class; absent in pre-Spec-002 recordings. */
  drivers: z.array(sessionDriverSchema).optional(),
  /** Track metadata from `WeekendInfo`; absent in older recordings. */
  trackInfo: trackInfoSchema.optional(),
});

export type TrackInfo = z.infer<typeof trackInfoSchema>;

export type SessionDriver = z.infer<typeof sessionDriverSchema>;
export type SessionEntry = z.infer<typeof sessionEntrySchema>;
export type SessionInfo = z.infer<typeof sessionInfoSchema>;

export const sourceStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle") }),
  z.object({ state: z.literal("connecting") }),
  z.object({ state: z.literal("live") }),
  z.object({ state: z.literal("disconnected"), reason: z.string() }),
  z.object({ state: z.literal("stopped") }),
]);

export type SourceStatus = z.infer<typeof sourceStatusSchema>;

/**
 * A source of telemetry frames. LiveSource reads the sim worker thread,
 * ReplaySource reads a recording.
 */
export interface TelemetrySource {
  start(): Promise<void>;
  stop(): Promise<void>;
  onFrame(cb: (frame: Frame) => void): void;
  onSession(cb: (session: SessionInfo) => void): void;
  onStatus(cb: (status: SourceStatus) => void): void;
}
