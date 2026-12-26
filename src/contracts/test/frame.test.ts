import { describe, expect, it } from "vitest";
import { frameSchema, recordingRecordSchema, sessionInfoSchema } from "../index";

const validFrame = {
  sessionTimeSeconds: 12.5,
  player: {
    speedMps: 55.1,
    lap: 3,
    lapDistPct: 0.42,
    throttle: 1,
    brake: 0,
    steeringAngleRad: -0.05,
    fuelLiters: 48.2,
  },
  cars: [
    { lap: 3, lapDistPct: 0.4, position: 1, onPitRoad: false, trackSurface: 3 },
    { lap: 3, lapDistPct: null, position: null, onPitRoad: null, trackSurface: null },
  ],
  carLeftRight: null,
};

describe("frameSchema", () => {
  it("accepts a frame with null sentinels", () => {
    expect(frameSchema.parse(validFrame)).toEqual(validFrame);
  });

  it("rejects NaN and Infinity so sentinels must be null", () => {
    const nan = {
      ...validFrame,
      player: { ...validFrame.player, speedMps: Number.NaN },
    };
    expect(frameSchema.safeParse(nan).success).toBe(false);

    const inf = {
      ...validFrame,
      player: { ...validFrame.player, fuelLiters: Number.POSITIVE_INFINITY },
    };
    expect(frameSchema.safeParse(inf).success).toBe(false);
  });

  it("rejects a missing per-car field", () => {
    const bad = {
      ...validFrame,
      cars: [{ lap: 1, lapDistPct: 0.1, position: 2, onPitRoad: false }],
    };
    expect(frameSchema.safeParse(bad).success).toBe(false);
  });

  it("still accepts a pre-Spec-002 frame with none of the new fields", () => {
    expect(frameSchema.safeParse(validFrame).success).toBe(true);
  });

  it("accepts the Spec 002 frame fields and keeps them nullable", () => {
    const frame = {
      ...validFrame,
      sessionNum: 1,
      playerCarIdx: 4,
      sessionFlags: 16384,
      sessionLapsRemainEx: 7,
      sessionTimeRemainSeconds: 512.5,
      player: { ...validFrame.player, incidents: 3 },
      cars: [
        {
          lap: 3,
          lapDistPct: 0.4,
          position: 1,
          onPitRoad: false,
          trackSurface: 3,
          classId: 2708,
          lastLapTimeSeconds: 92.1,
          bestLapTimeSeconds: 91.4,
        },
      ],
    };
    expect(frameSchema.parse(frame)).toEqual(frame);

    const nulled = {
      ...frame,
      sessionFlags: null,
      sessionLapsRemainEx: null,
      player: { ...frame.player, incidents: null },
      cars: [{ ...frame.cars[0], classId: null, lastLapTimeSeconds: null }],
    };
    expect(frameSchema.safeParse(nulled).success).toBe(true);
  });
});

describe("sessionInfoSchema", () => {
  it("still accepts a pre-Spec-002 session with only raw", () => {
    expect(sessionInfoSchema.parse({ raw: "{}" })).toEqual({ raw: "{}" });
  });

  it("accepts parsed sessions and drivers", () => {
    const session = {
      raw: "{}",
      driverCarIdx: 4,
      sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited", sessionTime: "2700" }],
      drivers: [{ carIdx: 4, name: "T. Driver", classId: 2708, className: "GT3" }],
    };
    expect(sessionInfoSchema.parse(session)).toEqual(session);
  });
});

describe("recordingRecordSchema", () => {
  it("parses header, session and frame records", () => {
    expect(
      recordingRecordSchema.parse({
        type: "header",
        formatVersion: 1,
        recordedAtIso: "2026-12-25T00:00:00.000Z",
      }).type,
    ).toBe("header");

    expect(
      recordingRecordSchema.parse({ type: "session", session: { raw: "..." } }).type,
    ).toBe("session");

    expect(recordingRecordSchema.parse({ type: "frame", frame: validFrame }).type).toBe(
      "frame",
    );
  });

  it("rejects an unknown record type", () => {
    expect(recordingRecordSchema.safeParse({ type: "bogus" }).success).toBe(false);
  });
});
