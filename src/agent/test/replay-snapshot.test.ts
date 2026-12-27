import { describe, expect, it } from "vitest";
import type { Frame, SessionInfo } from "../../contracts";
import { createEngine, type Engine } from "../../engine";
import {
  readReplaySnapshot,
  selectReplaySession,
  type ReplayPassSource,
  type ReplaySessionRange,
  type ReplaySourceFactory,
} from "../replay-snapshot";

const ranges: ReplaySessionRange[] = [
  { occurrence: 0, sessionNum: 1, startSeconds: 0, endSeconds: 180 },
  { occurrence: 1, sessionNum: 2, startSeconds: 0, endSeconds: 75 },
];

describe("selectReplaySession", () => {
  it("fails with the matching session ranges when --at is ambiguous", () => {
    expect(() => selectReplaySession(ranges, 30)).toThrow(
      "session=1 occurrence=1 range=0.000-180.000s",
    );
    expect(() => selectReplaySession(ranges, 30)).toThrow(
      "session=2 occurrence=2 range=0.000-75.000s",
    );
  });

  it("selects only the requested session when timestamps overlap", () => {
    expect(selectReplaySession(ranges, 30, 2)).toEqual(ranges[1]);
  });

  it("rejects timestamps outside the selected session range", () => {
    expect(() => selectReplaySession(ranges, 80, 2)).toThrow(
      "no session for --session 2 contains --at 80",
    );
  });
});

describe("readReplaySnapshot", () => {
  it("feeds only the selected session through the last frame at or before --at", async () => {
    const records: Array<
      | { type: "session"; session: SessionInfo }
      | { type: "frame"; frame: Frame }
    > = [
      { type: "session", session: sessionInfo(1) },
      { type: "frame", frame: frameAt(1, 0) },
      { type: "frame", frame: frameAt(1, 1) },
      { type: "frame", frame: frameAt(1, 2) },
      { type: "session", session: sessionInfo(2) },
      { type: "frame", frame: frameAt(2, 0) },
    ];
    const updatedFrames: Frame[] = [];
    const engine = createEngine();
    const engineFactory = (): Engine => ({
      update(frame, session) {
        updatedFrames.push(frame);
        return engine.update(frame, session);
      },
    });
    const sourceFactory: ReplaySourceFactory = () => {
      let stopped = false;
      const frameCallbacks: Array<(frame: Frame) => void> = [];
      const sessionCallbacks: Array<(session: SessionInfo) => void> = [];
      const source: ReplayPassSource = {
        onFrame(callback) {
          frameCallbacks.push(callback);
        },
        onSession(callback) {
          sessionCallbacks.push(callback);
        },
        async start() {
          for (const record of records) {
            if (stopped) {
              break;
            }
            if (record.type === "frame") {
              for (const callback of frameCallbacks) {
                callback(record.frame);
              }
            } else {
              for (const callback of sessionCallbacks) {
                callback(record.session);
              }
            }
          }
        },
        async stop() {
          stopped = true;
        },
      };
      return source;
    };

    const snapshot = await readReplaySnapshot(
      { path: "unused.gz", atSeconds: 1.5, sessionNum: 1 },
      { createSource: sourceFactory, createEngine: engineFactory },
    );

    expect(updatedFrames.map((frame) => [frame.sessionNum, frame.sessionTimeSeconds])).toEqual([
      [1, 0],
      [1, 1],
    ]);
    expect(snapshot.frame.sessionTimeSeconds).toBe(1);
    expect(snapshot.snapshotAgeMs).toBe(500);
    expect(snapshot.sessionRange.sessionNum).toBe(1);
  });
});

function frameAt(sessionNum: number, sessionTimeSeconds: number): Frame {
  return {
    sessionNum,
    sessionTimeSeconds,
    playerCarIdx: 0,
    sessionFlags: 0,
    sessionLapsRemainEx: null,
    sessionTimeRemainSeconds: null,
    player: {
      speedMps: 0,
      lap: 0,
      lapDistPct: 0,
      throttle: 0,
      brake: 0,
      steeringAngleRad: 0,
      fuelLiters: null,
      incidents: 0,
    },
    cars: [],
    carLeftRight: 0,
  };
}

function sessionInfo(sessionNum: number): SessionInfo {
  return {
    raw: "",
    driverCarIdx: 0,
    sessions: [
      { sessionNum, sessionType: "Race", sessionLaps: "10", sessionTime: null },
    ],
    drivers: [{ carIdx: 0, name: "Player", classId: 1, className: null }],
  };
}
