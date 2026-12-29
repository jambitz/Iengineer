import { describe, expect, it } from "vitest";
import type { Frame, SessionInfo } from "../../contracts";
import { createEngine } from "../../engine";
import { createSnapshotTools, formatLapTime } from "../tools";

const session = (sessionType: string): SessionInfo =>
  ({
    sessions: [{ sessionNum: 0, sessionType }],
    drivers: [
      { carIdx: 0, name: "Player", carNumber: "7", classId: 1 },
      { carIdx: 1, name: "Rival Bot", carNumber: "01", classId: 1 },
    ],
  }) as unknown as SessionInfo;

function frame(time: number, player: number, rival: number): Frame {
  const car = (progress: number, best: number) => ({
    lap: Math.floor(progress),
    lapDistPct: progress % 1,
    position: null,
    onPitRoad: false,
    trackSurface: 3,
    classId: 1,
    lastLapTimeSeconds: best + 1,
    bestLapTimeSeconds: best,
  });
  return {
    sessionTimeSeconds: time,
    sessionNum: 0,
    playerCarIdx: 0,
    carLeftRight: 1,
    player: {
      speedMps: 40, lap: Math.floor(player), lapDistPct: player % 1, throttle: 1,
      brake: 0, steeringAngleRad: 0, fuelLiters: 10, incidents: 4,
    },
    cars: [car(player, 92.44), car(rival, 93.1)],
  } as Frame;
}

function field(sessionType: string, includeDriverNames: boolean) {
  const engine = createEngine();
  let state = engine.update(frame(0, 1.1, 1.12), session(sessionType));
  for (let t = 1; t <= 10; t += 1) state = engine.update(frame(t, 1.1 + t * 0.01, 1.12 + t * 0.01));
  const [snapshot, all] = createSnapshotTools(state, 0, { includeDriverNames });
  return { snapshot: snapshot!.execute({}), all: all!.execute({}) as { drivers: unknown[]; onTrack: unknown } };
}

describe("field tool", () => {
  it("formats lap times with minutes past 60 seconds", () => {
    expect(formatLapTime(58.21)).toBe("58.2");
    expect(formatLapTime(92.44)).toBe("1:32.4");
    expect(formatLapTime(119.97)).toBe("2:00.0");
  });

  it("orders a race by track progress and gives the gap to any driver", () => {
    const { snapshot, all } = field("Race", true);
    expect(all.drivers[0]).toMatchObject({
      carNumber: "01", name: "Rival Bot", position: 1, gapSeconds: 2,
      relative: "ahead_of_you", bestLap: "1:33.1",
    });
    expect(all.drivers[1]).toMatchObject({ isYou: true, position: 2 });
    expect(snapshot).toMatchObject({ session: "race", yourIncidents: { value: 4 } });
  });

  it("orders qualifying by best lap without race gaps", () => {
    const { all } = field("Lone Qualify", true);
    expect(all.drivers[0]).toMatchObject({ isYou: true, position: 1, bestLap: "1:32.4" });
    expect(all.drivers[1]).toMatchObject({ position: 2, gapSeconds: null });
  });

  it.each(["Race", "Practice", "Lone Qualify"])(
    "names the car physically in front and behind in %s",
    (sessionType) => {
      const { all } = field(sessionType, true);
      expect(all).toMatchObject({
        onTrack: {
          carInFrontOfYou: { name: "Rival Bot", trackGapSeconds: 2, bestLap: "1:33.1" },
          carBehindYou: { carNumber: "01" },
        },
      });
    },
  );

  it("does not send names unless enabled", () => {
    expect(JSON.stringify(field("Race", false))).not.toContain("Rival Bot");
  });
});
