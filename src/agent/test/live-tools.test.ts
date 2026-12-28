import { describe, expect, it } from "vitest";
import { createEngine } from "../../engine";
import { createLiveRaceTools } from "../tools";

describe("createLiveRaceTools", () => {
  it("returns unknown before any telemetry frame arrives", () => {
    const tools = createLiveRaceTools(() => undefined);
    const gaps = tools.find((tool) => tool.name === "get_gaps")!;
    expect(gaps.execute({})).toEqual({
      status: "unknown",
      reason: "no telemetry received yet",
    });
  });

  it("reads the latest EngineState and dataAgeMs on every tool call", () => {
    const engine = createEngine();
    const state = engine.update({
      sessionTimeSeconds: 10,
      carLeftRight: null,
      player: {
        speedMps: 40,
        lap: 1,
        lapDistPct: 0.2,
        throttle: 1,
        brake: 0,
        steeringAngleRad: 0,
        fuelLiters: 12,
      },
      cars: [],
    });
    let ageMs = 25;
    const tools = createLiveRaceTools(() => ({ state, dataAgeMs: ageMs }));
    const fuel = tools.find((tool) => tool.name === "get_fuel")!;

    const first = fuel.execute({}) as { lapsOfFuel: { dataAgeMs: number } };
    expect(first.lapsOfFuel.dataAgeMs).toBe(25);

    ageMs = 140;
    const second = fuel.execute({}) as { lapsOfFuel: { dataAgeMs: number } };
    expect(second.lapsOfFuel.dataAgeMs).toBe(140);
  });
});
