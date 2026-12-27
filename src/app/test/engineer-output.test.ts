import { describe, expect, it } from "vitest";
import { createEngine } from "../../engine";
import { makeSession, run, simulate } from "../../engine/test/helpers";
import { formatLap } from "../engineer-output";

describe("formatLap", () => {
  it("prints lap diagnostics, identified gaps, both catches, and non-dash unknown details", () => {
    const session = makeSession({
      driverCarIdx: 1,
      sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "50" }],
      drivers: [
        { carIdx: 0, name: "A. Ahead", carNumber: "88", classId: 2708 },
        { carIdx: 1, name: "P. Player", carNumber: "12", classId: 2708 },
        { carIdx: 2, name: "B. Behind", carNumber: "7", classId: 2708 },
      ],
    });
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 120,
      stepSeconds: 0.25,
      sessionLapsRemainEx: 20,
      cars: [
        {
          carIdx: 0,
          classId: 2708,
          startProgress: 0.08,
          speed: 0.02,
          lastLapTimeSeconds: () => 100.5,
          bestLapTimeSeconds: 100.5,
        },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: () => 100,
          bestLapTimeSeconds: 100,
        },
        {
          carIdx: 2,
          classId: 2708,
          startProgress: 0,
          speed: 0.02,
          lastLapTimeSeconds: () => 99.5,
          bestLapTimeSeconds: 99.5,
        },
      ],
    });
    const state = run(createEngine(), frames, session);
    const output = formatLap(state);

    expect(output).toContain("completed lap");
    expect(output).toContain("clean");
    expect(output).toContain("gap ahead #88 A. Ahead");
    expect(output).toContain("gap behind #7 B. Behind");
    expect(output).toContain("catch ahead");
    expect(output).toContain("catch behind");
    expect(output).toContain("fewer than 3 clean laps for you");
    expect(output).toContain("fewer than 3 clean laps for #7 B. Behind");
    expect(output).toContain("closing rate");
    expect(output).toContain("samples");
    expect(output).toContain("fuel laps left");
    expect(output).toContain("race laps remaining");
    expect(output).toContain("laps remaining inputs");
    expect(output).toContain("fastest lap");
    expect(output.split("fastest lap:")[1]).not.toContain("samples");
    expect(output).not.toContain(" - ");
  });

  it("prints explicit reasons when race-only estimates are unavailable", () => {
    const session = makeSession({
      driverCarIdx: 1,
      sessions: [{ sessionNum: 1, sessionType: "Practice", sessionLaps: "unlimited" }],
    });
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 0,
      stepSeconds: 1,
      cars: [{ carIdx: 0, classId: 2708, startProgress: 0, speed: 0.02 }],
    });
    const output = formatLap(run(createEngine(), frames, session));

    expect(output).toContain("unknown (gaps are race-only");
    expect(output).toContain("unknown (no valid best lap time yet)");
    expect(output).not.toContain(" - ");
  });

  it("labels the timed-race last-lap fallback as low confidence", () => {
    const session = makeSession({
      driverCarIdx: 1,
      sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" }],
      drivers: [
        { carIdx: 0, name: "A. Ahead", classId: 2708 },
        { carIdx: 1, name: "P. Player", classId: 2708 },
      ],
    });
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 120,
      stepSeconds: 0.5,
      sessionTimeRemainSeconds: 250,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02, lastLapTimeSeconds: () => 100 },
      ],
    });

    const output = formatLap(run(createEngine(), frames, session));

    expect(output).toContain("race laps remaining: 3 laps (estimated, low confidence)");
    expect(output).toContain("leader lap=2");
    expect(output).toContain("leader last lap=100 s");
  });
});
