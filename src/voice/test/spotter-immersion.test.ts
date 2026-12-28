import { describe, expect, it } from "vitest";
import type { Frame } from "../../contracts";
import { TRACK_LOCATION_ON_TRACK } from "../../contracts/sdk";
import type { DriverSummary, EngineState } from "../../engine";
import { phraseIdsForLapTime } from "../phrases";
import { SpotterRules } from "../spotter-rules";

const unknown = { status: "unknown" as const, reason: "test" };
const ok = <T>(value: T) => ({ status: "ok" as const, value, sampleCount: 1 });

function frame(time: number, incidents = 0): Frame {
  return {
    sessionTimeSeconds: time,
    sessionNum: 0,
    playerCarIdx: 0,
    sessionFlags: 0,
    carLeftRight: 1,
    player: { lap: 2, throttle: 1, steeringAngleRad: 0, incidents },
    cars: [{ onPitRoad: false, trackSurface: TRACK_LOCATION_ON_TRACK }],
  } as unknown as Frame;
}

function state(fields: Record<string, unknown>): EngineState {
  const base: Record<string, unknown> = { completedLap: null, sessionKind: "race", ...fields };
  return new Proxy(base, {
    get: (target, key) => (key as string in target ? target[key as string] : unknown),
  }) as unknown as EngineState;
}

/** Drives a straight and returns everything said, as space-joined phrase ids. */
function drive(rules: SpotterRules, from: number, values: EngineState, incidents = 0): string[] {
  const said: string[] = [];
  for (let step = 0; step <= 10; step += 1) {
    const current =
      step === 0
        ? values
        : state({
            sessionKind: values.sessionKind,
            lapsRemaining: values.lapsRemaining,
            field: values.field,
          });
    for (const event of rules.update(frame(from + step / 2, incidents), undefined, undefined, current)) {
      said.push(event.call.phraseIds.join(" "));
    }
  }
  return said;
}

const lapDone = (lap: number, fields: Record<string, unknown>) =>
  state({ completedLap: { lap, lapTimeSeconds: 90, countedAsClean: true, reasons: [] }, ...fields });

describe("lap times", () => {
  it("uses minutes past 60 seconds and keeps the tenth", () => {
    expect(phraseIdsForLapTime(58.2)).toEqual(["number-50", "number-8", "point", "number-2"]);
    expect(phraseIdsForLapTime(65.04)).toEqual([
      "number-1", "number-0", "number-5", "point", "number-0",
    ]);
  });
});

describe("laps remaining", () => {
  it("speaks at half distance and at 4, 3, 2 and 1 only", () => {
    const rules = new SpotterRules();
    const announced: number[] = [];
    for (let lap = 1; lap <= 11; lap += 1) {
      const said = drive(rules, lap * 100, lapDone(lap, {
        lapsRemaining: ok({ laps: 12 - lap, estimated: false }),
      }));
      if (said.some((call) => /laps?-remaining|last-lap/.test(call))) announced.push(12 - lap);
    }
    expect(announced).toEqual([6, 4, 3, 2, 1]);
  });
});

describe("incidents", () => {
  it("reports the running total once per increase", () => {
    const rules = new SpotterRules();
    expect(drive(rules, 0, state({}), 0)).toEqual([]);
    expect(drive(rules, 100, state({}), 4)).toEqual(["incident-points number-4"]);
    expect(drive(rules, 200, state({}), 4)).toEqual([]);
  });
});

describe("practice and qualifying", () => {
  const driver = (fields: Partial<DriverSummary>) => ({ isPlayer: false, ...fields });
  const field = ok([
    driver({ classPosition: 1, bestLapSeconds: 91 }),
    driver({ isPlayer: true, classPosition: 2, bestLapSeconds: 92, lastLapSeconds: 92.4 }),
  ]);

  it("reports position and the gap to pole after a qualifying lap", () => {
    const said = drive(new SpotterRules(), 0, lapDone(3, { sessionKind: "qualifying", field }));
    expect(said).toEqual([
      "lap-time number-1 number-30 number-2 point number-4 position number-2 number-1 seconds to-pole",
    ]);
  });

  it("reports only the lap time in practice", () => {
    const said = drive(new SpotterRules(), 0, lapDone(3, { sessionKind: "practice", field }));
    expect(said).toEqual(["lap-time number-1 number-30 number-2 point number-4"]);
  });
});
