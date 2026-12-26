import { z } from "zod";
import { frameSchema } from "./frame";
import { sessionInfoSchema } from "./telemetry-source";

/**
 * Bump when the on-disk shape changes; replays warn on a mismatch. Version 2
 * added the Spec 002 frame/session fields, all optional, so v1 recordings still
 * parse (the engine reports the missing values as unknown).
 */
export const FORMAT_VERSION = 2;

export const headerRecordSchema = z.object({
  type: z.literal("header"),
  formatVersion: z.number().int().positive(),
  recordedAtIso: z.string(),
});

export const sessionRecordSchema = z.object({
  type: z.literal("session"),
  session: sessionInfoSchema,
});

export const frameRecordSchema = z.object({
  type: z.literal("frame"),
  frame: frameSchema,
});

export const recordingRecordSchema = z.discriminatedUnion("type", [
  headerRecordSchema,
  sessionRecordSchema,
  frameRecordSchema,
]);

export type HeaderRecord = z.infer<typeof headerRecordSchema>;
export type SessionRecord = z.infer<typeof sessionRecordSchema>;
export type FrameRecord = z.infer<typeof frameRecordSchema>;
export type RecordingRecord = z.infer<typeof recordingRecordSchema>;
