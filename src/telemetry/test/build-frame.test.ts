import { describe, expect, it } from "vitest";
import { buildFrame, type IrsdkTelemetry } from "../build-frame";

describe("buildFrame", () => {
  it("maps raw SDK variables into a frame", () => {
    const telemetry: IrsdkTelemetry = {
      Speed: { value: [55.1] },
      Lap: { value: [3] },
      LapDistPct: { value: [0.42] },
      Throttle: { value: [1] },
      Brake: { value: [0] },
      SteeringWheelAngle: { value: [-0.05] },
      FuelLevel: { value: [48.2] },
      CarLeftRight: { value: [0] },
      CarIdxLap: { value: [3, 2] },
      CarIdxLapDistPct: { value: [0.4, 0.35] },
      CarIdxPosition: { value: [1, 2] },
      CarIdxOnPitRoad: { value: [0, 1] },
      CarIdxTrackSurface: { value: [3, -1] },
    };

    expect(buildFrame(telemetry, 12.5)).toEqual({
      sessionTimeSeconds: 12.5,
      sessionNum: null,
      playerCarIdx: null,
      sessionFlags: null,
      sessionLapsRemainEx: null,
      sessionTimeRemainSeconds: null,
      player: {
        speedMps: 55.1,
        lap: 3,
        lapDistPct: 0.42,
        throttle: 1,
        brake: 0,
        steeringAngleRad: -0.05,
        fuelLiters: 48.2,
        incidents: null,
      },
      cars: [
        {
          lap: 3,
          lapDistPct: 0.4,
          position: 1,
          onPitRoad: false,
          trackSurface: 3,
          classId: null,
          lastLapTimeSeconds: null,
          bestLapTimeSeconds: null,
        },
        {
          lap: 2,
          lapDistPct: 0.35,
          position: 2,
          onPitRoad: true,
          trackSurface: null,
          classId: null,
          lastLapTimeSeconds: null,
          bestLapTimeSeconds: null,
        },
      ],
      carLeftRight: 0,
    });
  });

  it("maps the Spec 002 session, flag, class and lap-time variables", () => {
    const frame = buildFrame(
      {
        SessionNum: { value: [1] },
        PlayerCarIdx: { value: [4] },
        SessionFlags: { value: [16384] },
        SessionLapsRemainEx: { value: [7] },
        SessionTimeRemain: { value: [512.5] },
        PlayerCarMyIncidentCount: { value: [3] },
        CarIdxClass: { value: [2708, -1] },
        CarIdxLastLapTime: { value: [92.1, 0] },
        CarIdxBestLapTime: { value: [91.4, -1] },
      },
      5,
    );

    expect(frame.sessionNum).toBe(1);
    expect(frame.playerCarIdx).toBe(4);
    expect(frame.sessionFlags).toBe(16384);
    expect(frame.sessionLapsRemainEx).toBe(7);
    expect(frame.sessionTimeRemainSeconds).toBe(512.5);
    expect(frame.player.incidents).toBe(3);
    expect(frame.cars[0]?.classId).toBe(2708);
    expect(frame.cars[0]?.lastLapTimeSeconds).toBe(92.1);
    expect(frame.cars[0]?.bestLapTimeSeconds).toBe(91.4);
    // -1 class and 0/-1 lap times mean "unknown".
    expect(frame.cars[1]?.classId).toBeNull();
    expect(frame.cars[1]?.lastLapTimeSeconds).toBeNull();
    expect(frame.cars[1]?.bestLapTimeSeconds).toBeNull();
  });

  it("reports missing or sentinel values as null, never guessed", () => {
    const frame = buildFrame(
      {
        Speed: { value: [-1] },
        CarIdxLap: { value: [1] },
      },
      0,
    );

    expect(frame.player.speedMps).toBeNull();
    expect(frame.player.fuelLiters).toBeNull();
    expect(frame.player.lap).toBeNull();
    expect(frame.cars[0]?.lapDistPct).toBeNull();
    expect(frame.cars[0]?.position).toBeNull();
    expect(frame.cars[0]?.onPitRoad).toBeNull();
    expect(frame.carLeftRight).toBeNull();
  });

  it("preserves signed steering but treats NaN as unknown", () => {
    const frame = buildFrame(
      {
        SteeringWheelAngle: { value: [Number.NaN] },
      },
      0,
    );
    expect(frame.player.steeringAngleRad).toBeNull();

    const signed = buildFrame({ SteeringWheelAngle: { value: [-0.3] } }, 0);
    expect(signed.player.steeringAngleRad).toBe(-0.3);
  });

  it("sizes the car array from the longest CarIdx array", () => {
    const frame = buildFrame(
      {
        CarIdxLap: { value: [1, 2, 3] },
        CarIdxPosition: { value: [1] },
      },
      0,
    );
    expect(frame.cars).toHaveLength(3);
  });
});
