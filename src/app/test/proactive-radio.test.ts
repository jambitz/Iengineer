import { describe, expect, it } from "vitest";
import { SESSION_FLAGS_CHECKERED, type Frame } from "../../contracts";
import { RaceEventDetector, type DriverSummary, type EngineState, type RaceEvent } from "../../engine";
import { createPttBeeps } from "../../voice/ptt-beeps";
import { eventPrompt, ProactiveRadio } from "../proactive-radio";

const unknown = { status: "unknown" as const, reason: "test" };
const frame = (time: number, flags = 0): Frame =>
  ({
    sessionTimeSeconds: time,
    sessionNum: 0,
    sessionFlags: flags,
    player: { speedMps: 40, throttle: 1, steeringAngleRad: 0 },
  }) as unknown as Frame;

function state(position: number, completedLap = false): EngineState {
  const driver = (carIdx: number, classPosition: number) =>
    ({
      carIdx,
      carNumber: String(carIdx),
      name: `Bot ${carIdx}`,
      isPlayer: carIdx === 0,
      classPosition,
      onPitRoad: false,
      offTrack: false,
      bestLapSeconds: 92.4,
      averageLapSeconds: 93,
      cleanLapCount: 5,
      gapToPlayerSeconds: 1,
    }) as DriverSummary;
  const others = [1, 2, 3, 4].filter((value) => value !== position);
  return {
    sessionKind: "race",
    field: {
      status: "ok",
      sampleCount: 4,
      value: [driver(0, position), ...others.map((value, i) => driver(i + 1, value))],
    },
    completedLap: completedLap ? { lap: 1 } : null,
    fastestLap: unknown,
    playerIncidents: { status: "ok", value: 2, sampleCount: 1 },
    carInFrontOnTrack: unknown,
  } as unknown as EngineState;
}

const types = (events: RaceEvent[]) => events.map((event) => event.type);

describe("RaceEventDetector", () => {
  it("reports the start, a held overtake and the win at the line, each once", () => {
    const detector = new RaceEventDetector();
    expect(types(detector.update(frame(0), state(2)))).toEqual(["race-start"]);
    detector.update(frame(90), state(2, true));
    detector.update(frame(94), state(2));
    expect(types(detector.update(frame(95), state(1)))).toEqual([]);
    expect(types(detector.update(frame(99), state(1)))).toEqual(["position-gained"]);
    const finish = detector.update(frame(200, SESSION_FLAGS_CHECKERED), state(1, true));
    expect(finish[0]).toMatchObject({
      type: "finish",
      facts: { won: true, finishPosition: 1, gridPosition: 2, positionsGained: 1 },
    });
    expect(detector.update(frame(201, SESSION_FLAGS_CHECKERED), state(4, true))).toEqual([]);
  });

  it("ignores a position that flickers", () => {
    const detector = new RaceEventDetector();
    detector.update(frame(0), state(2));
    detector.update(frame(90), state(2, true));
    detector.update(frame(94), state(2));
    for (let t = 95; t < 110; t += 1) {
      expect(detector.update(frame(t), state(t % 2 === 0 ? 1 : 2))).toEqual([]);
    }
  });
});

describe("ProactiveRadio", () => {
  const event = (type: RaceEvent["type"], priority: number): RaceEvent => ({ type, priority, facts: {} });

  it("waits for a straight, a free radio and the minimum gap", () => {
    const radio = new ProactiveRadio({ minGapMs: 10_000 });
    radio.add([event("fastest-lap", 3), event("position-gained", 2)], 0);
    expect(radio.next(frame(0), 0, false)).toBeUndefined();
    expect(radio.next(frame(2), 2_000, true)).toBeUndefined();
    expect(radio.next(frame(2), 2_000, false)?.type).toBe("position-gained");
    expect(radio.next(frame(5), 5_000, false)).toBeUndefined();
    expect(radio.next(frame(13), 13_000, false)?.type).toBe("fastest-lap");
  });

  it("drops stale comments", () => {
    const radio = new ProactiveRadio();
    radio.add([event("fastest-lap", 3)], 0);
    radio.next(frame(0), 0, true);
    expect(radio.next(frame(30), 30_000, false)).toBeUndefined();
  });
});

describe("eventPrompt", () => {
  const event: RaceEvent = {
    type: "fastest-lap",
    priority: 3,
    facts: { driver: { carNumber: "7", name: "Bot Seven" }, lapTimeSeconds: 92.44 },
  };

  it("formats lap times and sends names only when allowed", () => {
    expect(eventPrompt(event, true)).toContain("Bot Seven");
    expect(eventPrompt(event, true)).toContain("1:32.4");
    expect(eventPrompt(event, false)).not.toContain("Bot Seven");
  });
});

describe("createPttBeeps", () => {
  it("makes one beep on press and two on release, in every channel", () => {
    const { press, release } = createPttBeeps({ sampleRateHz: 48_000, channelCount: 2 });
    expect(press.samples).toHaveLength(2 * 2880);
    expect(release.samples).toHaveLength(2 * (2 * 2880 + 2400));
    expect(press.samples[200]).toBe(press.samples[201]);
  });
});
