import { describe, expect, it } from "vitest";
import type { Frame } from "../../contracts";
import { createEngine } from "../../engine";
import { createRaceTools } from "../tools";

function frame(): Frame {
  return {
    sessionTimeSeconds: 12,
    sessionNum: 1,
    playerCarIdx: 0,
    sessionFlags: 0,
    sessionLapsRemainEx: null,
    sessionTimeRemainSeconds: null,
    player: {
      speedMps: 0,
      lap: 1,
      lapDistPct: 0.1,
      throttle: 0,
      brake: 0,
      steeringAngleRad: 0,
      fuelLiters: 40,
      incidents: 0,
    },
    cars: [],
    carLeftRight: 0,
  };
}

describe("createRaceTools", () => {
  it("returns both gaps with units, sample count, and snapshot age", async () => {
    const base = createEngine().update(frame());
    const state = {
      ...base,
      gapAhead: {
        status: "ok" as const,
        value: { gapSeconds: 1.26, lapsApart: 0 },
        sampleCount: 4,
      },
    };
    const tools = createRaceTools(state, 250);
    const gaps = tools.find((tool) => tool.name === "get_gaps");
    if (gaps === undefined) {
      throw new Error("get_gaps tool is missing");
    }

    const result = await gaps.execute({});

    expect(result).toMatchObject({
      ahead: {
        status: "ok",
        value: { gapSeconds: 1.26, lapsApart: 0 },
        units: "seconds",
        sampleCount: 4,
        dataAgeMs: 250,
      },
      behind: {
        status: "unknown",
        reason: expect.any(String),
        units: "seconds",
        dataAgeMs: 250,
      },
    });
    expect(gaps.outputSchema.safeParse(result).success).toBe(true);
    expect(gaps.inputSchema.safeParse({}).success).toBe(true);
    expect(gaps.inputSchema.safeParse({ carIdx: 4 }).success).toBe(false);
  });

  it("keeps race status free of driver names", async () => {
    const base = createEngine().update(frame());
    const state = {
      ...base,
      fastestLap: {
        status: "ok" as const,
        sampleCount: 1,
        value: {
          overall: {
            carIdx: 1,
            driverName: "Private Driver",
            carNumber: "27",
            lapTimeSeconds: 91.2,
          },
          inPlayerClass: null,
          changed: true,
        },
      },
    };
    const tools = createRaceTools(state, 0);
    const raceStatus = tools.find((tool) => tool.name === "get_race_status");
    if (raceStatus === undefined) {
      throw new Error("get_race_status tool is missing");
    }

    const result = await raceStatus.execute({});

    expect(JSON.stringify(result)).not.toContain("Private Driver");
    expect(result).toMatchObject({
      fastestLap: {
        status: "ok",
        value: {
          overall: { carNumber: "27", lapTimeSeconds: 91.2 },
        },
      },
    });
  });

  it("removes competitor names from catch-estimate unknown reasons", () => {
    const base = createEngine().update(frame());
    const state = {
      ...base,
      closingRateBehindSecondsPerLap: {
        status: "unknown" as const,
        reason: "fewer than 3 clean laps for #7 Private Driver",
      },
      lapsToCatchBehind: {
        status: "unknown" as const,
        reason: "fewer than 3 clean laps for #7 Private Driver",
      },
    };
    const tools = createRaceTools(state, 0);
    const catchEstimate = tools.find(
      (tool) => tool.name === "get_catch_estimate",
    );
    if (catchEstimate === undefined) {
      throw new Error("get_catch_estimate tool is missing");
    }

    const result = catchEstimate.execute({});

    expect(JSON.stringify(result)).not.toContain("Private Driver");
    expect(result).toMatchObject({
      behind: {
        closingRateSecondsPerLap: {
          status: "unknown",
          reason: "catch estimate unavailable for the car behind",
        },
        lapsToCatch: {
          status: "unknown",
          reason: "catch estimate unavailable for the car behind",
        },
      },
    });
  });
});
