import { describe, expect, it } from "vitest";
import type { Frame } from "../../contracts";
import type { EngineState, Estimate } from "../../engine";
import {
  SESSION_FLAGS_BLUE,
  SESSION_FLAGS_CAUTION,
  SESSION_FLAGS_CHECKERED,
  SESSION_FLAGS_WHITE,
  SESSION_FLAGS_YELLOW,
  SESSION_FLAGS_YELLOW_WAVING,
  TRACK_LOCATION_ON_TRACK,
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

function unknownEstimate<T>(): Estimate<T> {
  return { status: "unknown", reason: "not available in this test" };
}

function knownEstimate<T>(value: T, sampleCount = 1): Estimate<T> {
  return { status: "ok", value, sampleCount };
}

function straightFrame(sessionTimeSeconds: number, overrides: Partial<Frame> = {}): Frame {
  const value = frame({
    ...overrides,
    sessionTimeSeconds,
    playerCarIdx: 0,
    cars: [
      {
        lap: 1,
        lapDistPct: 0,
        position: 1,
        onPitRoad: false,
        trackSurface: TRACK_LOCATION_ON_TRACK,
      },
    ],
  });
  return {
    ...value,
    player: {
      ...value.player,
      throttle: 1,
      steeringAngleRad: 0,
    },
  };
}

function engineState(overrides: Partial<EngineState> = {}): EngineState {
  return {
    progress: unknownEstimate(),
    order: unknownEstimate(),
    gapAhead: unknownEstimate(),
    gapBehind: unknownEstimate(),
    battleAhead: unknownEstimate(),
    battleBehind: unknownEstimate(),
    sessionKind: null,
    playerIncidents: unknownEstimate(),
    field: unknownEstimate(),
    carInFrontOnTrack: unknownEstimate(),
    carBehindOnTrack: unknownEstimate(),
    closingRateSecondsPerLap: unknownEstimate(),
    lapsToCatch: unknownEstimate(),
    closingRateBehindSecondsPerLap: unknownEstimate(),
    lapsToCatchBehind: unknownEstimate(),
    paceSecondsPerLap: unknownEstimate(),
    paceConfidence: null,
    paceDrop: unknownEstimate(),
    fastestLap: unknownEstimate(),
    lapsRemaining: unknownEstimate(),
    lapsRemainingInputs: {
      sessionNum: 1,
      sessionType: "Race",
      sessionLaps: "50",
      sessionTime: null,
      sessionTimeSeconds: 0,
      sessionLapsRemainEx: null,
      sessionTimeRemainSeconds: null,
      sessionFlags: 0,
      leaderPaceSecondsPerLap: null,
      leaderCurrentLap: null,
      leaderLastLapTimeSeconds: null,
    },
    fuelPerLap: unknownEstimate(),
    lapsOfFuel: unknownEstimate(),
    completedLap: null,
    ...overrides,
  };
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

  it("holds lap estimates until a straight and phrases low confidence tentatively", () => {
    const rules = new SpotterRules();
    const noBattle = {
      battleAhead: knownEstimate(false),
      battleBehind: knownEstimate(false),
      lapsRemaining: knownEstimate({ laps: 3, estimated: false }),
      lapsOfFuel: knownEstimate(8),
    };
    rules.update(straightFrame(0), 0, "Race", engineState(noBattle));

    const lapState = engineState({
      ...noBattle,
      completedLap: {
        lap: 2,
        lapTimeSeconds: 100,
        countedAsClean: true,
        reasons: [],
      },
      lapsRemaining: knownEstimate({
        laps: 3,
        estimated: true,
        confidence: "low",
      }),
      gapAhead: knownEstimate({ gapSeconds: 1.26, lapsApart: 0 }, 3),
      lapsToCatch: knownEstimate({
        closing: true,
        laps: 2.34,
        beforeFinish: true,
        confidence: "low",
      }, 2),
      lapsOfFuel: knownEstimate(5.54, 2),
    });
    expect(rules.update(straightFrame(0.5), 500, "Race", lapState)).toEqual([]);

    const events = rules.update(
      straightFrame(1),
      1000,
      "Race",
      engineState({ ...lapState, completedLap: null }),
    );

    expect(events.map((event) => event.trigger)).toMatchObject([
      { input: "EngineState", event: "laps-remaining" },
      { input: "EngineState", event: "lap-update" },
    ]);
    expect(events[0]?.call.phraseIds).toEqual([
      "about",
      "number-3",
      "laps-remaining",
    ]);
    expect(events[1]?.call.phraseIds).toEqual([
      "gap-ahead",
      "number-1",
      "point",
      "number-3",
      "seconds",
      "catch-ahead",
      "about",
      "number-2",
      "point",
      "number-3",
      "laps",
      "fuel",
      "about",
      "number-5",
      "point",
      "number-5",
      "laps",
    ]);
    expect(events[1]?.sessionTimeSeconds).toBe(0.5);
    expect(formatSpotterCall(events[1]!)).toContain("input=EngineState event=lap-update");
    expect(formatSpotterCall(events[1]!)).toContain(
      '"gapAhead":{"status":"ok","value":{"gapSeconds":1.26',
    );
    rules.update(
      straightFrame(1.1),
      1100,
      "Race",
      engineState({
        ...noBattle,
        lapsRemaining: knownEstimate({ laps: 2, estimated: false }),
      }),
    );
    expect(events[0]?.call.isStillValid(rules.validationState)).toBe(false);
  });

  it("announces battle and fuel-low activations once, then rearms when they clear", () => {
    const rules = new SpotterRules();
    const initialState = engineState({
      battleAhead: knownEstimate(false),
      battleBehind: knownEstimate(false),
      lapsRemaining: knownEstimate({ laps: 3, estimated: false }),
      lapsOfFuel: knownEstimate(8),
    });
    rules.update(straightFrame(0), 0, "Race", initialState);

    const activeState = engineState({
      battleAhead: knownEstimate(true, 3),
      battleBehind: knownEstimate(false),
      gapAhead: knownEstimate({ gapSeconds: 0.8, lapsApart: 0 }, 3),
      lapsRemaining: knownEstimate({ laps: 3, estimated: false }),
      lapsOfFuel: knownEstimate(3.4, 2),
    });
    const first = rules.update(straightFrame(1), 1000, "Race", activeState);
    const repeated = rules.update(straightFrame(1.25), 1250, "Race", activeState);

    expect(first.map((event) => event.trigger)).toMatchObject([
      { input: "EngineState", event: "battle", direction: "ahead" },
      { input: "EngineState", event: "fuel-low" },
    ]);
    expect(first[0]?.call.phraseIds).toEqual(["battle-ahead"]);
    expect(first[1]?.call.phraseIds).toEqual([
      "fuel-low",
      "about",
      "number-3",
      "point",
      "number-4",
      "laps",
    ]);
    expect(first[0]?.call.priority).toBe(4);
    expect(first[0]?.call.isStillValid(rules.validationState)).toBe(true);
    expect(repeated).toEqual([]);

    const cleared = engineState({
      battleAhead: knownEstimate(false),
      battleBehind: knownEstimate(false),
      lapsRemaining: knownEstimate({ laps: 3, estimated: false }),
      lapsOfFuel: knownEstimate(4),
    });
    expect(rules.update(straightFrame(1.5), 1500, "Race", cleared)).toEqual([]);
    const reactivated = rules.update(straightFrame(1.75), 1750, "Race", activeState);

    expect(reactivated.map((event) => event.trigger)).toMatchObject([
      { input: "EngineState", event: "battle", direction: "ahead" },
      { input: "EngineState", event: "fuel-low" },
    ]);
  });

  it("waits for a full straight interval and remains silent for unknown metrics", () => {
    const rules = new SpotterRules();
    const initialState = engineState({
      battleAhead: knownEstimate(false),
      battleBehind: knownEstimate(false),
    });
    rules.update(straightFrame(0), 0, "Race", initialState);
    const activeState = engineState({
      battleAhead: knownEstimate(true),
      battleBehind: knownEstimate(false),
    });
    const offStraightFrame = straightFrame(0.5);
    expect(
      rules.update(
        {
          ...offStraightFrame,
          player: {
            ...offStraightFrame.player,
            throttle: 0,
            steeringAngleRad: 0.3,
          },
        },
        500,
        "Race",
        activeState,
      ),
    ).toEqual([]);
    const pitLaneFrame = straightFrame(0.6);
    expect(
      rules.update(
        {
          ...pitLaneFrame,
          cars: [{ ...pitLaneFrame.cars[0]!, onPitRoad: true }],
        },
        600,
        "Race",
        activeState,
      ),
    ).toEqual([]);
    expect(rules.update(straightFrame(0.75), 750, "Race", activeState)).toEqual([]);
    expect(rules.update(straightFrame(1.74), 1740, "Race", activeState)).toEqual([]);
    const battle = rules.update(straightFrame(1.75), 1750, "Race", activeState);
    expect(battle.map((event) => event.call.phraseIds)).toEqual([["battle-ahead"]]);

    const unknownRules = new SpotterRules();
    const unknownLap = engineState({
      completedLap: {
        lap: 1,
        lapTimeSeconds: null,
        countedAsClean: null,
        reasons: ["time unavailable"],
      },
    });
    unknownRules.update(straightFrame(0), 0, "Race", engineState());
    expect(unknownRules.update(straightFrame(1), 1000, "Race", unknownLap)).toEqual([]);
  });

  it("invalidates queued engine calls after the car leaves a straight", () => {
    const rules = new SpotterRules();
    rules.update(
      straightFrame(0),
      0,
      "Race",
      engineState({
        battleAhead: knownEstimate(false),
        battleBehind: knownEstimate(false),
      }),
    );
    const events = rules.update(
      straightFrame(1),
      1000,
      "Race",
      engineState({
        battleAhead: knownEstimate(true),
        battleBehind: knownEstimate(false),
      }),
    );
    const offStraightFrame = straightFrame(1.1);
    rules.update(
      {
        ...offStraightFrame,
        player: {
          ...offStraightFrame.player,
          steeringAngleRad: 0.2,
        },
      },
      1100,
      "Race",
      engineState({
        battleAhead: knownEstimate(true),
        battleBehind: knownEstimate(false),
      }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]?.call.isStillValid(rules.validationState)).toBe(false);
  });

  it("uses the last-lap call for an exact one-lap remainder", () => {
    const rules = new SpotterRules();
    rules.update(
      straightFrame(0),
      0,
      "Race",
      engineState({ battleAhead: knownEstimate(false), battleBehind: knownEstimate(false) }),
    );
    const events = rules.update(
      straightFrame(1),
      1000,
      "Race",
      engineState({
        completedLap: {
          lap: 4,
          lapTimeSeconds: 100,
          countedAsClean: true,
          reasons: [],
        },
        lapsRemaining: knownEstimate({ laps: 1, estimated: false }),
        battleAhead: knownEstimate(false),
        battleBehind: knownEstimate(false),
      }),
    );

    expect(events.map((event) => event.call.phraseIds)).toEqual([["last-lap"]]);
    expect(formatSpotterCall(events[0]!)).toContain(
      '"lapsRemaining":{"status":"ok","value":{"laps":1,"estimated":false}',
    );
  });
});
