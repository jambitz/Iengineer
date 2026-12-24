import { z } from "zod";
import type { Frame } from "./frame";

export const sessionInfoSchema = z.object({
  raw: z.string(),
});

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
