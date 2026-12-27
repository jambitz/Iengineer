import { describe, expect, it } from "vitest";
import type { Frame } from "../../contracts";
import {
  SESSION_FLAGS_BLUE,
  SESSION_FLAGS_CAUTION,
  SESSION_FLAGS_CHECKERED,
  SESSION_FLAGS_WHITE,
  SESSION_FLAGS_YELLOW,
  SESSION_FLAGS_YELLOW_WAVING,
} from "../../contracts/sdk";
import { formatSpotterCall, SpotterRules } from "../spotter-rules";

function frame(overrides: Partial<Frame> = {}): Frame {
  return {
    sessionTimeSeconds: 0,
    sessionNum: 1,
    playerCarIdx: 7,
    sessionFlags: 0,
    sessionLapsRemainEx: null,
    sessionTimeRemainSeconds: null,
    player: {
      speedMps: null,
      lap: null,
      lapDistPct: null,
      throttle: null,
      brake: null,
      steeringAngleRad: null,
      fuelLiters: null,
      incidents: null,
    },
    cars: [],
    carLeftRight: 1,
    ...overrides,
  };
}

function frameWithLap(
  lap: number | null,
  overrides: Partial<Frame> = {},
): Frame {
  const value = frame(overrides);
  return { ...value, player: { ...value.player, lap } };
}

describe("SpotterRules", () => {
  it("maps side enum transitions to calls and suppresses repeated values", () => {
    const rules = new SpotterRules();
    rules.update(frame({ carLeftRight: 1 }));

    const left = rules.update(frame({ sessionTimeSeconds: 1, carLeftRight: 2 }));
    const repeated = rules.update(frame({ sessionTimeSeconds: 1.1, carLeftRight: 2 }));
    const threeWide = rules.update(frame({ sessionTimeSeconds: 1.2, carLeftRight: 4 }));
    const twoLeft = rules.update(frame({ sessionTimeSeconds: 1.3, carLeftRight: 5 }));
    const twoRight = rules.update(frame({ sessionTimeSeconds: 1.4, carLeftRight: 6 }));

    expect(left.map((event) => event.call.phraseIds)).toEqual([["car-left"]]);
    expect(repeated).toEqual([]);
    expect(threeWide.map((event) => event.call.phraseIds)).toEqual([["three-wide"]]);
    expect(twoLeft.map((event) => event.call.phraseIds)).toEqual([["two-cars-left"]]);
    expect(twoRight.map((event) => event.call.phraseIds)).toEqual([["two-cars-right"]]);
    expect(left[0]?.trigger).toMatchObject({
      input: "CarLeftRight",
      previousValue: 1,
      currentValue: 2,
      meaning: "CarLeft",
    });
    expect(left[0]?.call.priority).toBe(1);
  });

  it("announces clear only after 250 ms of clear and not after unknown or Off", () => {
    const rules = new SpotterRules();
    const side = rules.update(frame({ carLeftRight: 2 }));
    rules.update(frame({ sessionTimeSeconds: 0.1, carLeftRight: 0 }));
    rules.update(frame({ sessionTimeSeconds: 0.8, carLeftRight: null }));
    const clearStart = rules.update(frame({ sessionTimeSeconds: 1, carLeftRight: 1 }));
    const beforeStable = rules.update(
      frame({ sessionTimeSeconds: 1.249, carLeftRight: 1 }),
    );
    const clear = rules.update(frame({ sessionTimeSeconds: 1.25, carLeftRight: 1 }));

    expect(side.map((event) => event.call.phraseIds)).toEqual([["car-left"]]);
    expect(clearStart).toEqual([]);
    expect(beforeStable).toEqual([]);
    expect(clear.map((event) => event.call.phraseIds)).toEqual([["clear"]]);
    expect(clear[0]?.trigger).toMatchObject({
      input: "CarLeftRight",
      previousValue: 2,
      currentValue: 1,
      meaning: "Clear",
      stableForMs: 250,
    });
    expect(formatSpotterCall(clear[0]!)).toContain(
      "input=CarLeftRight 2->1 (Clear)",
    );
    expect(clear[0]?.call.isStillValid(rules.validationState)).toBe(true);

    const sideAgain = rules.update(
      frame({ sessionTimeSeconds: 1.3, carLeftRight: 3 }),
    );
    expect(sideAgain.map((event) => event.call.phraseIds)).toEqual([["car-right"]]);
    expect(clear[0]?.call.isStillValid(rules.validationState)).toBe(false);
  });

  it("treats yellow and caution bits as one activation and re-arms after deactivation", () => {
    const rules = new SpotterRules();
    const caution = rules.update(
      frame({ sessionTimeSeconds: 1, sessionFlags: SESSION_FLAGS_CAUTION }),
    );
    const overlappingYellow = rules.update(
      frame({
        sessionTimeSeconds: 2,
        sessionFlags: SESSION_FLAGS_CAUTION | SESSION_FLAGS_YELLOW,
      }),
    );
    rules.update(frame({ sessionTimeSeconds: 3, sessionFlags: 0 }));
    const yellowWaving = rules.update(
      frame({ sessionTimeSeconds: 4, sessionFlags: SESSION_FLAGS_YELLOW_WAVING }),
    );

    expect(caution.map((event) => event.call.phraseIds)).toEqual([["yellow-flag"]]);
    expect(caution[0]?.trigger).toMatchObject({
      input: "SessionFlags",
      flag: "yellow",
      currentValue: SESSION_FLAGS_CAUTION,
      activatedMask: SESSION_FLAGS_CAUTION,
    });
    expect(overlappingYellow).toEqual([]);
    expect(yellowWaving.map((event) => event.call.phraseIds)).toEqual([
      ["yellow-flag"],
    ]);
    expect(caution[0]?.call.priority).toBe(2);
  });

  it("emits independent blue, white, and checkered calls once per activation", () => {
    const rules = new SpotterRules();
    const first = rules.update(
      frame({
        sessionTimeSeconds: 1,
        sessionFlags: SESSION_FLAGS_BLUE | SESSION_FLAGS_WHITE | SESSION_FLAGS_CHECKERED,
      }),
    );
    const repeated = rules.update(
      frame({
        sessionTimeSeconds: 2,
        sessionFlags: SESSION_FLAGS_BLUE | SESSION_FLAGS_WHITE | SESSION_FLAGS_CHECKERED,
      }),
    );
    const nullFlags = rules.update(
      frame({ sessionTimeSeconds: 3, sessionFlags: null }),
    );
    rules.update(frame({ sessionTimeSeconds: 4, sessionFlags: 0 }));
    const blueAgain = rules.update(
      frame({ sessionTimeSeconds: 5, sessionFlags: SESSION_FLAGS_BLUE }),
    );

    expect(first.map((event) => event.call.phraseIds)).toEqual([
      ["blue-flag"],
      ["white-flag"],
      ["checkered-flag"],
    ]);
    expect(repeated).toEqual([]);
    expect(nullFlags).toEqual([]);
    expect(blueAgain.map((event) => event.call.phraseIds)).toEqual([["blue-flag"]]);
  });

  it("suppresses a race-start blue flag on the opening lap, but announces later activations", () => {
    const rules = new SpotterRules();
    rules.update(
      frameWithLap(1, {
        sessionTimeSeconds: 32.067,
        sessionFlags: 0x40040200,
      }),
      32067,
      "Race",
    );
    const openingLap = rules.update(
      frameWithLap(1, {
        sessionTimeSeconds: 32.083,
        sessionFlags: 0x10040024,
      }),
      32083,
      "Race",
    );
    rules.update(
      frameWithLap(2, {
        sessionTimeSeconds: 100,
        sessionFlags: 0x10040004,
      }),
      100000,
      "Race",
    );
    const laterActivation = rules.update(
      frameWithLap(2, {
        sessionTimeSeconds: 101,
        sessionFlags: 0x10040024,
      }),
      101000,
      "Race",
    );

    expect(openingLap).toEqual([]);
    expect(laterActivation.map((event) => event.call.phraseIds)).toEqual([
      ["blue-flag"],
    ]);

    const unknownLapRules = new SpotterRules();
    unknownLapRules.update(
      frameWithLap(null, { sessionFlags: 0 }),
      0,
      "Race",
    );
    expect(
      unknownLapRules.update(
        frameWithLap(null, {
          sessionTimeSeconds: 1,
          sessionFlags: 0x10040024,
        }),
        1000,
        "Race",
      ),
    ).toEqual([]);
  });

  it("does not apply the opening-lap blue filter outside a race", () => {
    const rules = new SpotterRules();
    rules.update(frameWithLap(1, { sessionFlags: 0 }), 0, "Practice");

    const blue = rules.update(
      frameWithLap(1, {
        sessionTimeSeconds: 1,
        sessionFlags: SESSION_FLAGS_BLUE,
      }),
      1000,
      "Practice",
    );

    expect(blue.map((event) => event.call.phraseIds)).toEqual([["blue-flag"]]);
  });

  it("resets edge detection when the session changes and logs trigger inputs with session time", () => {
    const rules = new SpotterRules();
    rules.update(
      frame({
        sessionTimeSeconds: 9,
        sessionNum: 1,
        carLeftRight: 1,
        sessionFlags: 0,
      }),
    );
    const first = rules.update(
      frame({
        sessionTimeSeconds: 10,
        sessionNum: 1,
        carLeftRight: 2,
        sessionFlags: SESSION_FLAGS_BLUE,
      }),
      1234,
    );
    const nextSession = rules.update(
      frame({
        sessionTimeSeconds: 0,
        sessionNum: 2,
        carLeftRight: 2,
        sessionFlags: SESSION_FLAGS_BLUE,
      }),
      5678,
    );

    expect(nextSession.map((event) => event.call.phraseIds)).toEqual([
      ["car-left"],
      ["blue-flag"],
    ]);
    expect(formatSpotterCall(first[0]!)).toContain("session=1 time=10.000s");
    expect(formatSpotterCall(first[0]!)).toContain("input=CarLeftRight 1->2");
    expect(formatSpotterCall(first[1]!)).toContain("input=SessionFlags");
  });
});
