import type { Frame } from "@iengineer/contracts";

export function makeFrame(index: number, carCount = 2): Frame {
  return {
    sessionTimeSeconds: Number((index * 0.1).toFixed(3)),
    player: {
      speedMps: 50 + index,
      lap: 1 + Math.floor(index / 100),
      lapDistPct: (index % 100) / 100,
      throttle: 1,
      brake: 0,
      steeringAngleRad: index % 2 === 0 ? 0 : -0.05,
      fuelLiters: 40,
    },
    cars: Array.from({ length: carCount }, (_unused, car) => ({
      lap: 1,
      lapDistPct: 0.1 * car,
      position: car + 1,
      onPitRoad: false,
      trackSurface: 3,
    })),
    carLeftRight: null,
  };
}
