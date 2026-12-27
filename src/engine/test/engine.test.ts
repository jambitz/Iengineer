import { describe, expect, it } from "vitest";
import { SESSION_FLAGS_CHECKERED, SESSION_FLAGS_WHITE } from "../../contracts";
import { createEngine, type Engine, type Estimate } from "../index";
import {
  makeSession,
  NOT_IN_WORLD,
  ON_TRACK,
  run,
  runAll,
  simulate,
  type SimCar,
  type SimOptions,
} from "./helpers";

const RACE_SESSION = makeSession({
  driverCarIdx: 1,
  sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" }],
  drivers: [
    { carIdx: 0, name: "A. Ahead", carNumber: "88", classId: 2708 },
    { carIdx: 1, name: "P. Player", carNumber: "12", classId: 2708 },
    { carIdx: 2, name: "B. Behind", carNumber: "7", classId: 2708 },
  ],
});

function okValue<T>(estimate: Estimate<T>): T {
  if (estimate.status !== "ok") {
    throw new Error(`expected ok, got unknown: ${estimate.reason}`);
  }
  return estimate.value;
}

/** Three cars at the same speed, spaced 0.06 and 0.02 of a lap apart. */
function constantSpeedFrames(overrides: Partial<SimOptions> = {}): ReturnType<typeof simulate> {
  return simulate({
    playerCarIdx: 1,
    durationSeconds: 20,
    stepSeconds: 0.5,
    cars: [
      { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02 },
      { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02 },
      { carIdx: 2, classId: 2708, startProgress: 0.0, speed: 0.02 },
    ],
    ...overrides,
  });
}

/**
 * Two cars at the same constant speed but reporting different lap times, so the
 * gap (from progress) and the pace (from `CarIdxLastLapTime`) are set
 * independently. Gap 3.0 s, closing 0.5 s/lap -> 6 laps.
 */
function catchFrames(overrides: Partial<SimOptions> = {}): ReturnType<typeof simulate> {
  return simulate({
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
      },
      {
        carIdx: 1,
        classId: 2708,
        startProgress: 0.02,
        speed: 0.02,
        lastLapTimeSeconds: () => 100,
      },
    ],
    ...overrides,
  });
}

const LAP_LIMITED_SESSION = makeSession({
  driverCarIdx: 1,
  sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "50" }],
  drivers: [
    { carIdx: 0, name: "A. Ahead", classId: 2708 },
    { carIdx: 1, name: "P. Player", classId: 2708 },
  ],
});

const TIMED_RACE_SESSION = makeSession({
  driverCarIdx: 1,
  sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" }],
  drivers: [
    { carIdx: 0, name: "A. Ahead", classId: 2708 },
    { carIdx: 1, name: "P. Player", classId: 2708 },
  ],
});

const TWO_CAR_SESSION = makeSession({
  driverCarIdx: 1,
  sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" }],
  drivers: [
    { carIdx: 0, name: "A. Ahead", classId: 2708 },
    { carIdx: 1, name: "P. Player", classId: 2708 },
  ],
});

describe("gaps", () => {
  it("is within 0.05 s of the exact value when the cars hold a constant speed", () => {
    const state = run(createEngine(), constantSpeedFrames(), RACE_SESSION);

    // 0.06 of a lap at 0.02 laps/s, and 0.02 of a lap behind.
    expect(okValue(state.gapAhead).gapSeconds).toBeCloseTo(3.0, 2);
    expect(okValue(state.gapBehind).gapSeconds).toBeCloseTo(1.0, 2);
    expect(okValue(state.gapAhead).lapsApart).toBe(0);
    expect(okValue(state.gapBehind).lapsApart).toBe(0);
  });

  it("is unknown on the first frame, before there is history to interpolate", () => {
    const frames = constantSpeedFrames();
    const state = run(createEngine(), frames.slice(0, 1), RACE_SESSION);
    expect(state.gapAhead.status).toBe("unknown");
    expect(state.gapBehind.status).toBe("unknown");
  });

  it("is unknown when the adjacent car is on pit road", () => {
    const frames = constantSpeedFrames({
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, onPitRoad: (t) => t >= 10 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02 },
        { carIdx: 2, classId: 2708, startProgress: 0.0, speed: 0.02 },
      ],
    });
    const state = run(createEngine(), frames, RACE_SESSION);
    expect(state.gapAhead.status).toBe("unknown");
  });

  it("is unknown when the adjacent car is not in the world", () => {
    const frames = constantSpeedFrames({
      cars: [
        {
          carIdx: 0,
          classId: 2708,
          startProgress: 0.08,
          speed: 0.02,
          trackSurface: (t) => (t >= 10 ? NOT_IN_WORLD : ON_TRACK),
        },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02 },
        { carIdx: 2, classId: 2708, startProgress: 0.0, speed: 0.02 },
      ],
    });
    const state = run(createEngine(), frames, RACE_SESSION);
    expect(state.gapAhead.status).toBe("unknown");
  });

  it("reports lapsApart for a lapped rival", () => {
    const frames = simulate({
      playerCarIdx: 0,
      durationSeconds: 40,
      stepSeconds: 0.25,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.02, speed: 0.05 },
        { carIdx: 1, classId: 2708, startProgress: 0.5, speed: 0.005 },
      ],
    });
    const state = run(createEngine({ historySeconds: 200 }), frames, RACE_SESSION);

    // The player has no one ahead; the only rival is more than a lap down.
    expect(state.gapAhead.status).toBe("unknown");
    expect(okValue(state.gapBehind).lapsApart).toBe(1);
  });

  it("follows the order when a rival overtakes", () => {
    const frames = simulate({
      playerCarIdx: 0,
      durationSeconds: 20,
      stepSeconds: 0.5,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.1, speed: 0.02 },
        { carIdx: 1, classId: 2708, startProgress: 0.08, speed: 0.03 },
      ],
    });
    const session = makeSession({
      driverCarIdx: 0,
      sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" }],
      drivers: [
        { carIdx: 0, name: "P. Player", classId: 2708 },
        { carIdx: 1, name: "R. Rival", classId: 2708 },
      ],
    });

    // At 1.5 s the player still leads; by 20 s the faster rival is past.
    const first = run(createEngine(), frames.slice(0, 4), session);
    const last = run(createEngine(), frames, session);

    expect(okValue(first.order).map((entry) => entry.carIdx)).toEqual([0, 1]);
    expect(okValue(last.order).map((entry) => entry.carIdx)).toEqual([1, 0]);
    expect(first.gapBehind.status).toBe("ok");
    expect(last.gapAhead.status).toBe("ok");
  });

  it("ignores cars in another class and keeps the fastest lap for each", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 10,
      stepSeconds: 0.5,
      cars: [
        { carIdx: 0, classId: 92, startProgress: 0.1, speed: 0.02, bestLapTimeSeconds: 90.0 },
        { carIdx: 1, classId: 2708, startProgress: 0.05, speed: 0.02, bestLapTimeSeconds: 92.0 },
      ],
    });
    const session = makeSession({
      driverCarIdx: 1,
      sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" }],
      drivers: [
        { carIdx: 0, name: "F. Fast", classId: 92 },
        { carIdx: 1, name: "P. Player", classId: 2708 },
      ],
    });

    const state = run(createEngine(), frames, session);

    expect(okValue(state.order).map((entry) => entry.carIdx)).toEqual([1]);
    expect(state.gapAhead.status).toBe("unknown");

    const fastest = okValue(state.fastestLap);
    expect(fastest.overall?.carIdx).toBe(0);
    expect(fastest.inPlayerClass?.carIdx).toBe(1);
  });

  it("becomes unknown after a gap in the frames", () => {
    const frames = constantSpeedFrames();
    const previous = frames[frames.length - 1];
    if (previous === undefined) {
      throw new Error("expected frames");
    }
    const jump = { ...previous, sessionTimeSeconds: previous.sessionTimeSeconds + 500 };
    const state = run(createEngine(), [...frames, jump], RACE_SESSION);
    expect(state.gapAhead.status).toBe("unknown");
  });
});

describe("pace and catch", () => {
  it("reports a battle for adjacent same-class cars within one second", () => {
    const state = run(
      createEngine(),
      simulate({
        playerCarIdx: 1,
        durationSeconds: 120,
        stepSeconds: 0.25,
        cars: [
          { carIdx: 0, classId: 2708, startProgress: 0.04, speed: 0.02 },
          { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02 },
          { carIdx: 2, classId: 2708, startProgress: 0, speed: 0.02 },
        ],
      }),
      RACE_SESSION,
    );

    expect(state.battleAhead).toMatchObject({ status: "ok", value: true });
    expect(state.battleBehind).toMatchObject({ status: "ok", value: true });
  });

  it("reports false outside the battle gap and unknown when an adjacent gap is unavailable", () => {
    const spreadOut = run(
      createEngine(),
      simulate({
        playerCarIdx: 1,
        durationSeconds: 120,
        stepSeconds: 0.25,
        cars: [
          { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02 },
          { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02 },
          { carIdx: 2, classId: 2708, startProgress: 0, speed: 0.02 },
        ],
      }),
      RACE_SESSION,
    );
    const alone = run(
      createEngine(),
      simulate({
        playerCarIdx: 0,
        durationSeconds: 2,
        stepSeconds: 0.25,
        cars: [{ carIdx: 0, classId: 2708, startProgress: 0, speed: 0.02 }],
      }),
      makeSession({
        driverCarIdx: 0,
        sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "50" }],
        drivers: [{ carIdx: 0, name: "Player", classId: 2708 }],
      }),
    );

    expect(spreadOut.battleAhead).toMatchObject({ status: "ok", value: false });
    expect(alone.battleAhead.status).toBe("unknown");
    expect(alone.battleBehind.status).toBe("unknown");
  });

  it("gives 6 laps to catch for a 3.0 s gap closing at 0.5 s/lap", () => {
    const state = run(
      createEngine(),
      catchFrames({ durationSeconds: 200 }),
      LAP_LIMITED_SESSION,
    );

    expect(okValue(state.closingRateSecondsPerLap)).toBeCloseTo(0.5, 2);
    const estimate = okValue(state.lapsToCatch);
    expect(estimate.closing).toBe(true);
    if (!estimate.closing) {
      throw new Error("expected closing");
    }
    expect(estimate.laps).toBeCloseTo(6, 1);
    expect(estimate.beforeFinish).toBe(true);
    expect(estimate.confidence).toBe("low");
  });

  it("keeps pace and catch unknown until both cars have three clean laps", () => {
    const state = run(createEngine(), catchFrames({ durationSeconds: 150 }), LAP_LIMITED_SESSION);

    expect(state.paceSecondsPerLap.status).toBe("unknown");
    expect(state.lapsToCatch.status).toBe("unknown");
  });

  it("uses car number and name in unknown catch reasons, and calls the player you", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 150,
      stepSeconds: 0.25,
      cars: [
        {
          carIdx: 0,
          classId: 2708,
          startProgress: 0.08,
          speed: 0.02,
          lastLapTimeSeconds: () => 100.5,
        },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: () => 100,
        },
        {
          carIdx: 2,
          classId: 2708,
          startProgress: 0,
          speed: 0.02,
          lastLapTimeSeconds: () => 99.5,
        },
      ],
    });
    const state = run(createEngine(), frames, RACE_SESSION);

    expect(state.lapsToCatch).toMatchObject({
      status: "unknown",
      reason: "fewer than 3 clean laps for you",
    });
    expect(state.lapsToCatchBehind).toMatchObject({
      status: "unknown",
      reason: "fewer than 3 clean laps for #7 B. Behind",
    });
  });

  it("reports the car number and name of adjacent cars and estimates catch from behind", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 200,
      stepSeconds: 0.25,
      sessionTimeRemainSeconds: 3000,
      cars: [
        {
          carIdx: 0,
          classId: 2708,
          startProgress: 0.08,
          speed: 0.02,
          lastLapTimeSeconds: () => 100.5,
        },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: () => 100,
        },
        {
          carIdx: 2,
          classId: 2708,
          startProgress: 0,
          speed: 0.02,
          lastLapTimeSeconds: () => 99.5,
        },
      ],
    });
    const state = run(createEngine(), frames, RACE_SESSION);

    const order = okValue(state.order);
    expect(order.find((entry) => entry.carIdx === 0)).toMatchObject({
      carNumber: "88",
      driverName: "A. Ahead",
    });
    expect(order.find((entry) => entry.carIdx === 2)).toMatchObject({
      carNumber: "7",
      driverName: "B. Behind",
    });
    expect(okValue(state.closingRateBehindSecondsPerLap)).toBeCloseTo(0.5, 2);
    const catchEstimate = okValue(state.lapsToCatchBehind);
    expect(catchEstimate.closing).toBe(true);
    expect(catchEstimate.confidence).toBe("low");
    if (catchEstimate.closing) {
      expect(catchEstimate.laps).toBeCloseTo(2, 1);
      expect(catchEstimate.beforeFinish).toBe(true);
    }
  });

  it("warns once when the pace drops 0.6 s over a stint of 10 clean laps", () => {
    const frames = catchFrames({
      durationSeconds: 560,
      stepSeconds: 1,
      cars: [
        {
          carIdx: 0,
          classId: 2708,
          startProgress: 0.08,
          speed: 0.02,
          lastLapTimeSeconds: () => 100.5,
        },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: (completedLaps) => (completedLaps <= 5 ? 100 : 100.6),
        },
      ],
    });
    const state = run(createEngine(), frames, LAP_LIMITED_SESSION);

    const drop = okValue(state.paceDrop);
    expect(drop.firstHalfMedianSeconds).toBeCloseTo(100, 2);
    expect(drop.lastHalfMedianSeconds).toBeCloseTo(100.6, 2);
    expect(drop.warningCount).toBe(1);
  });

  it("does not warn for a 0.3 s pace drop", () => {
    const frames = catchFrames({
      durationSeconds: 560,
      stepSeconds: 1,
      cars: [
        {
          carIdx: 0,
          classId: 2708,
          startProgress: 0.08,
          speed: 0.02,
          lastLapTimeSeconds: () => 100.5,
        },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: (completedLaps) => (completedLaps <= 5 ? 100 : 100.3),
        },
      ],
    });
    const state = run(createEngine(), frames, LAP_LIMITED_SESSION);
    expect(state.paceDrop.status).toBe("unknown");
  });
});

describe("fuel", () => {
  it("gives 10.0 laps of fuel for 2.5 L/lap and 25 L", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 200,
      stepSeconds: 0.5,
      playerFuelLiters: (completedLaps) => 35 - 2.5 * completedLaps,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02, lastLapTimeSeconds: () => 100 },
      ],
    });
    const state = run(createEngine(), frames, TWO_CAR_SESSION);

    expect(okValue(state.fuelPerLap)).toBeCloseTo(2.5, 3);
    expect(okValue(state.lapsOfFuel)).toBeCloseTo(10.0, 2);
  });

  it("ignores a lap that was refuelled", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 120,
      stepSeconds: 0.5,
      playerFuelLiters: (completedLaps) => (completedLaps < 2 ? 30 - 2.5 * completedLaps : 40),
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02, lastLapTimeSeconds: () => 100 },
      ],
    });
    const state = run(createEngine(), frames, TWO_CAR_SESSION);

    // The opening lap is excluded and the next lap is refuelled.
    expect(state.fuelPerLap.status).toBe("unknown");
  });
});

describe("clean laps", () => {
  it("exposes the completed lap time and the reason a lap was excluded", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 120,
      stepSeconds: 1,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: () => 100,
          trackSurface: (time) => (time > 55 && time < 65 ? NOT_IN_WORLD : ON_TRACK),
        },
      ],
    });
    const states = runAll(createEngine(), frames, TWO_CAR_SESSION);
    const completedLaps = states.flatMap((state) =>
      state.completedLap === null ? [] : [state.completedLap],
    );

    expect(completedLaps[0]).toMatchObject({
      lap: 0,
      lapTimeSeconds: 100,
      countedAsClean: false,
      reasons: ["opening lap"],
    });
    expect(completedLaps[1]).toMatchObject({
      lap: 1,
      lapTimeSeconds: 100,
      countedAsClean: false,
      reasons: ["not on track"],
    });
  });

  it("excludes a lap after the player is towed back to the pits", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 300,
      stepSeconds: 1,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: () => 100,
          trackSurface: (t) => (t > 50 && t < 60 ? NOT_IN_WORLD : ON_TRACK),
        },
      ],
    });
    const state = run(createEngine(), frames, TWO_CAR_SESSION);

    // The opening and towed laps are excluded; four clean laps remain.
    const pace = state.paceSecondsPerLap;
    if (pace.status !== "ok") {
      throw new Error(`expected ok, got unknown: ${pace.reason}`);
    }
    expect(pace.value).toBeCloseTo(100, 2);
    expect(pace.sampleCount).toBe(4);
  });

  it("uses a first lap as the 107% baseline only once, without retroactive reclassification", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 250,
      stepSeconds: 1,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: (lap) => [0, 95, 108.04, 100.06, 97, 99][lap] ?? 99,
        },
      ],
    });
    const states = runAll(createEngine(), frames, TWO_CAR_SESSION);
    const completedLaps = states.flatMap((state) =>
      state.completedLap === null ? [] : [state.completedLap],
    );
    const state = states.at(-1);

    expect(completedLaps[0]?.countedAsClean).toBe(false);
    expect(completedLaps[0]?.reasons).toContain("opening lap");
    expect(completedLaps[1]).toMatchObject({
      lap: 1,
      lapTimeSeconds: 108.04,
      countedAsClean: true,
    });
    expect(state?.paceSecondsPerLap.status).toBe("ok");
    if (state?.paceSecondsPerLap.status === "ok") {
      expect(state.paceSecondsPerLap.sampleCount).toBe(4);
    }
    expect(state?.paceConfidence).toBe("low");
  });

  it("marks pace and catch confidence normal at five clean laps", () => {
    const state = run(
      createEngine(),
      catchFrames({ durationSeconds: 300 }),
      LAP_LIMITED_SESSION,
    );

    expect(state.paceConfidence).toBe("normal");
    expect(okValue(state.lapsToCatch).confidence).toBe("normal");
  });

  it("reports unknown pace when the lap-time field is missing, never a wall-clock default", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 160,
      stepSeconds: 1,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02 },
      ],
    });
    const state = run(createEngine(), frames, TWO_CAR_SESSION);

    // The laps are otherwise clean, but without `CarIdxLastLapTime` there is no
    // lap time to measure, so pace stays unknown rather than a derived default.
    expect(state.paceSecondsPerLap.status).toBe("unknown");
  });
});

describe("fastest lap", () => {
  const session = makeSession({
    driverCarIdx: 1,
    sessions: [
      { sessionNum: 1, sessionType: "Race", sessionLaps: "50" },
      { sessionNum: 2, sessionType: "Practice", sessionLaps: "unlimited" },
      { sessionNum: 3, sessionType: "Qualify", sessionLaps: "unlimited" },
    ],
    drivers: [
      { carIdx: 0, name: "A. Ahead", classId: 2708 },
      { carIdx: 1, name: "P. Player", classId: 2708 },
      { carIdx: 2, name: "C. Other", classId: 92 },
    ],
  });

  const cars: SimCar[] = [
    { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, bestLapTimeSeconds: 91.4 },
    { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02, bestLapTimeSeconds: 92.0 },
    { carIdx: 2, classId: 92, startProgress: 0.0, speed: 0.02, bestLapTimeSeconds: 90.0 },
  ];

  function singleFrame(sessionNum: number): ReturnType<typeof simulate> {
    return simulate({ cars, playerCarIdx: 1, durationSeconds: 0, stepSeconds: 1, sessionNum });
  }

  it("reports the fastest overall and in class, and fires once per change", () => {
    const engine = createEngine();
    const race = singleFrame(1);

    const first = run(engine, race, session);
    const fastest = okValue(first.fastestLap);
    expect(fastest.overall?.carIdx).toBe(2);
    expect(fastest.overall?.driverName).toBe("C. Other");
    expect(fastest.inPlayerClass?.carIdx).toBe(0);
    expect(fastest.changed).toBe(true);

    // Same frame again: nothing changed, so no new event.
    const second = run(engine, race, session);
    expect(okValue(second.fastestLap).changed).toBe(false);
  });

  it("is available in practice and qualifying, and resets on a session change", () => {
    const engine = createEngine();
    run(engine, singleFrame(1), session);

    const practice = run(engine, singleFrame(2), session);
    expect(practice.gapAhead.status).toBe("unknown");
    expect(practice.fastestLap.status).toBe("ok");
    expect(okValue(practice.fastestLap).overall?.carIdx).toBe(2);
    // New session, so the holder counts as a change again.
    expect(okValue(practice.fastestLap).changed).toBe(true);

    const qualifying = run(engine, singleFrame(3), session);
    expect(qualifying.fastestLap.status).toBe("ok");
    expect(okValue(qualifying.fastestLap).changed).toBe(true);
  });
});

describe("laps remaining", () => {
  it("uses the leader's last non-opening lap as a low-confidence timed fallback", () => {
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
    const state = run(createEngine(), frames, TIMED_RACE_SESSION);

    expect(state.lapsRemaining).toMatchObject({
      status: "ok",
      value: { laps: 3, estimated: true, confidence: "low" },
    });
    expect(state.lapsRemainingInputs).toMatchObject({
      leaderPaceSecondsPerLap: null,
      leaderCurrentLap: 2,
      leaderLastLapTimeSeconds: 100,
    });
  });

  it("does not use an opening-lap time as the timed fallback", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 60,
      stepSeconds: 0.5,
      sessionTimeRemainSeconds: 250,
      cars: [
        {
          carIdx: 0,
          classId: 2708,
          startProgress: 0.08,
          speed: 0.02,
          lastLapTimeSeconds: () => 100,
          bestLapTimeSeconds: 95,
        },
        {
          carIdx: 1,
          classId: 2708,
          startProgress: 0.02,
          speed: 0.02,
          lastLapTimeSeconds: () => 100,
          bestLapTimeSeconds: 95,
        },
      ],
    });
    const state = run(createEngine(), frames, TIMED_RACE_SESSION);

    expect(state.lapsRemaining).toMatchObject({
      status: "unknown",
      reason: "timed race without a clean leader pace or non-opening lap time",
    });
    expect(state.lapsRemainingInputs).toMatchObject({
      leaderCurrentLap: 1,
      leaderLastLapTimeSeconds: 100,
    });
  });

  it("uses white and checkered flags instead of an overtime timer reset", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 300,
      stepSeconds: 0.5,
      sessionTimeRemainSeconds: 745,
      sessionLapsRemainEx: 32767,
      sessionFlags: SESSION_FLAGS_CHECKERED,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02, lastLapTimeSeconds: () => 100 },
      ],
    });
    const state = run(createEngine(), frames, TIMED_RACE_SESSION);

    expect(okValue(state.lapsRemaining)).toEqual({ laps: 0, estimated: true });
    expect(state.lapsRemainingInputs).toMatchObject({
      sessionType: "Race",
      sessionLaps: "unlimited",
      sessionLapsRemainEx: 32767,
      sessionTimeRemainSeconds: 745,
      sessionFlags: SESSION_FLAGS_CHECKERED,
      leaderPaceSecondsPerLap: 100,
    });

    const whiteFlagState = run(
      createEngine(),
      frames.map((frame) => ({ ...frame, sessionFlags: SESSION_FLAGS_WHITE })),
      TIMED_RACE_SESSION,
    );
    expect(okValue(whiteFlagState.lapsRemaining)).toEqual({ laps: 1, estimated: true });
  });

  it("estimates a timed race within one lap of the real result", () => {
    const frames = simulate({
      playerCarIdx: 1,
      durationSeconds: 300,
      stepSeconds: 0.5,
      sessionTimeRemainSeconds: 250,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02, lastLapTimeSeconds: () => 100 },
      ],
    });
    const state = run(createEngine(), frames, TIMED_RACE_SESSION);

    const remaining = okValue(state.lapsRemaining);
    expect(remaining.estimated).toBe(true);
    // 250 s left at a 100 s lap: two full laps plus the one that ends after time.
    expect(Math.abs(remaining.laps - 3)).toBeLessThanOrEqual(1);
    expect(remaining.laps).toBe(3);
  });

  it("uses the session value in a lap-limited race", () => {
    const state = run(createEngine(), catchFrames(), LAP_LIMITED_SESSION);
    const remaining = okValue(state.lapsRemaining);
    expect(remaining).toEqual({ laps: 20, estimated: false });
  });
});

describe("state lifecycle", () => {
  it("clears pace and fuel on a session change", () => {
    const session = makeSession({
      driverCarIdx: 1,
      sessions: [
        { sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" },
        { sessionNum: 2, sessionType: "Race", sessionLaps: "unlimited" },
      ],
      drivers: [
        { carIdx: 0, name: "A. Ahead", classId: 2708 },
        { carIdx: 1, name: "P. Player", classId: 2708 },
      ],
    });
    const engine = createEngine();
    const race = run(engine, catchFrames({ durationSeconds: 300 }), session);
    expect(race.paceSecondsPerLap.status).toBe("ok");

    const nextSession = simulate({
      playerCarIdx: 1,
      durationSeconds: 0,
      stepSeconds: 1,
      sessionNum: 2,
      cars: [
        { carIdx: 0, classId: 2708, startProgress: 0.08, speed: 0.02, lastLapTimeSeconds: () => 100 },
        { carIdx: 1, classId: 2708, startProgress: 0.02, speed: 0.02, lastLapTimeSeconds: () => 100 },
      ],
    });
    const afterChange = run(engine, nextSession, session);
    expect(afterChange.paceSecondsPerLap.status).toBe("unknown");
  });
});

describe("determinism and speed", () => {
  it("gives identical output for the same input sequence", () => {
    const frames = catchFrames();
    const first = runAll(createEngine(), frames, LAP_LIMITED_SESSION);
    const second = runAll(createEngine(), frames, LAP_LIMITED_SESSION);
    expect(second).toEqual(first);
  });

  it("processes a frame in under 2 ms at p95", () => {
    const frames = simulate({
      playerCarIdx: 2,
      durationSeconds: 200,
      stepSeconds: 0.1,
      cars: [0, 1, 2, 3].map((carIdx) => ({
        carIdx,
        classId: 2708,
        startProgress: carIdx * 0.02,
        speed: 0.02,
        lastLapTimeSeconds: () => 100,
      })),
    });
    const session = makeSession({
      driverCarIdx: 2,
      sessions: [{ sessionNum: 1, sessionType: "Race", sessionLaps: "unlimited" }],
      drivers: [0, 1, 2, 3].map((carIdx) => ({
        carIdx,
        name: `Car ${carIdx}`,
        classId: 2708,
      })),
    });

    const engine: Engine = createEngine();
    const durations: number[] = [];
    for (const frame of frames) {
      const started = performance.now();
      engine.update(frame, session);
      durations.push(performance.now() - started);
    }
    durations.sort((a, b) => a - b);
    const p95 = durations[Math.floor(0.95 * durations.length)] ?? 0;
    expect(p95).toBeLessThan(2);
  });
});
