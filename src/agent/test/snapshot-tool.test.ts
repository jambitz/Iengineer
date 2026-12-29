import { describe, expect, it } from "vitest";
import type { EngineState } from "../../engine";
import { createLiveRaceTools, createSnapshotTools } from "../tools";

const ok = <T>(value: T) => ({ status: "ok" as const, value, sampleCount: 3 });

function state(fields: Record<string, unknown>): EngineState {
  const overrides = { sessionKind: "race", ...fields };
  const unknown = { status: "unknown", reason: "not enough data" };
  return new Proxy(overrides as unknown as EngineState, {
    get: (target, key) => (target as unknown as Record<string, unknown>)[key as string] ?? unknown,
  });
}

function read(overrides: Record<string, unknown>) {
  return createSnapshotTools(state(overrides), 0)[0]!.execute({}) as {
    carAhead: { trend: { value: unknown }; gap: { value: unknown } };
    carBehind: { trend: { value: unknown } };
  };
}

describe("race snapshot tool", () => {
  it.each([
    [-0.7596, 0.5, "car_ahead_pulling_away", "car_behind_catching_you"],
    [0.7596, -0.5, "you_are_catching", "you_are_pulling_away"],
    [0.05, -0.05, "stable", "stable"],
  ])("spells out direction for rates %s / %s", (ahead, behind, aheadTrend, behindTrend) => {
    const result = read({
      closingRateSecondsPerLap: ok(ahead),
      closingRateBehindSecondsPerLap: ok(behind),
    });
    expect(result.carAhead.trend.value).toMatchObject({ trend: aheadTrend });
    expect(result.carBehind.trend.value).toMatchObject({ trend: behindTrend });
    expect(JSON.stringify(result)).not.toContain("-0.");
  });

  it("rounds values so the engineer can read them out", () => {
    const result = read({
      gapAhead: ok({ gapSeconds: 4.8712, lapsApart: 0 }),
      closingRateSecondsPerLap: ok(-0.7596),
    });
    expect(result.carAhead.gap.value).toEqual({ seconds: 4.9, lapsApart: 0 });
    expect(result.carAhead.trend.value).toMatchObject({ secondsPerLap: 0.8 });
  });

  it("is the only live tool and reads the latest state on each call", () => {
    const source: { state?: EngineState } = {};
    const tools = createLiveRaceTools(() => source.state && { state: source.state, dataAgeMs: 5 });
    expect(tools.map((tool) => tool.name)).toEqual(["get_race_snapshot", "get_field", "get_track_info"]);
    expect(tools[0]!.execute({})).toMatchObject({ status: "unknown" });
    source.state = state({ lapsOfFuel: ok(12.34) });
    expect(tools[0]!.execute({})).toMatchObject({ lapsOfFuel: { value: 12.3 } });
  });
});
