import { describe, expect, it } from "vitest";
import { buildSession } from "../build-session";

describe("buildSession", () => {
  it("maps sessions, drivers and the player car index from parsed YAML", () => {
    const session = buildSession({
      DriverInfo: {
        DriverCarIdx: 4,
        Drivers: [
          {
            CarIdx: 2,
            UserName: "A. Rival",
            CarNumber: "12",
            CarClassID: 2708,
            CarClassShortName: "GT3",
          },
          {
            CarIdx: 4,
            UserName: "T. Driver",
            CarNumber: "4",
            CarClassID: 2708,
            CarClassShortName: "GT3",
          },
        ],
      },
      SessionInfo: {
        Sessions: [
          { SessionNum: 0, SessionType: "Practice", SessionLaps: "unlimited", SessionTime: "3600" },
          { SessionNum: 1, SessionType: "Race", SessionLaps: "50", SessionTime: "unlimited" },
        ],
      },
    });

    expect(session.driverCarIdx).toBe(4);
    expect(session.sessions).toEqual([
      { sessionNum: 0, sessionType: "Practice", sessionLaps: "unlimited", sessionTime: "3600" },
      { sessionNum: 1, sessionType: "Race", sessionLaps: "50", sessionTime: "unlimited" },
    ]);
    expect(session.drivers?.[1]).toEqual({
      carIdx: 4,
      name: "T. Driver",
      carNumber: "4",
      classId: 2708,
      className: "GT3",
    });
    expect(session.raw).toContain("T. Driver");
  });

  it("does not guess: missing YAML fields become null, bad entries are dropped", () => {
    const session = buildSession({
      DriverInfo: { Drivers: [{ CarIdx: 1 }, { UserName: "No car index" }] },
      SessionInfo: { Sessions: [{ SessionType: "Race" }] },
    });

    expect(session.driverCarIdx).toBeNull();
    expect(session.sessions).toEqual([]);
    expect(session.drivers).toEqual([]);
  });

  it("tolerates a missing or non-object session payload", () => {
    expect(buildSession(undefined).sessions).toEqual([]);
    expect(buildSession(undefined).drivers).toEqual([]);
    expect(buildSession("not yaml").drivers).toEqual([]);
  });
});
