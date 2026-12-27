import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import type { Frame } from "../../contracts";
import { FORMAT_VERSION } from "../../contracts/recording";
import { ReplaySource } from "../../telemetry/replay-source";
import { formatSpotterCall, SpotterRules } from "../spotter-rules";

function frame(
  sessionTimeSeconds: number,
  carLeftRight: number | null,
  sessionFlags: number | null,
): Frame {
  return {
    sessionTimeSeconds,
    sessionNum: 1,
    playerCarIdx: 7,
    sessionFlags,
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
    carLeftRight,
  };
}

describe("spotter replay", () => {
  let directory: string | undefined;

  afterEach(async () => {
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true });
      directory = undefined;
    }
  });

  it("replays identical side and flag calls with session times and trigger inputs", async () => {
    directory = await mkdtemp(join(tmpdir(), "iengineer-spotter-replay-"));
    const path = join(directory, "spotter.jsonl.gz");
    const frames = [
      frame(0, 1, 0),
      frame(1, 2, 0),
      frame(2, 1, 0),
      frame(2.25, 1, 32),
      frame(3, 1, 0),
    ];
    const records = [
      { type: "header", formatVersion: FORMAT_VERSION, recordedAtIso: "2026-01-01T00:00:00Z" },
      ...frames.map((frameValue) => ({ type: "frame", frame: frameValue })),
    ];
    await writeFile(
      path,
      gzipSync(`${records.map((record) => JSON.stringify(record)).join("\n")}\n`),
    );

    const replay = async (): Promise<string[]> => {
      const source = new ReplaySource({ path, speed: "max" });
      const rules = new SpotterRules();
      const calls: string[] = [];
      source.onFrame((frameValue) => {
        for (const event of rules.update(frameValue)) {
          calls.push(formatSpotterCall(event));
        }
      });
      await source.start();
      return calls;
    };
    const firstRun = await replay();
    const secondRun = await replay();

    expect(secondRun).toEqual(firstRun);
    expect(firstRun).toHaveLength(3);
    expect(firstRun[0]).toContain("session=1 time=1.000s");
    expect(firstRun[0]).toContain("input=CarLeftRight 1->2");
    expect(firstRun[1]).toContain("input=CarLeftRight");
    expect(firstRun[2]).toContain("input=SessionFlags");
  });
});
