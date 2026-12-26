import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Frame, SessionInfo, SourceStatus } from "../../contracts";
import type { Logger } from "../log";
import { ReplaySource } from "../replay-source";
import { makeFrame } from "./helpers";

const tempDirs: string[] = [];

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "iengineer-replay-"));
  tempDirs.push(dir);
  return join(dir, "recording.jsonl.gz");
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function spyLogger(): Logger & { warn: ReturnType<typeof vi.fn> } {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function header(formatVersion = 1): unknown {
  return { type: "header", formatVersion, recordedAtIso: "2026-12-25T00:00:00.000Z" };
}

function frameRecord(frame: Frame): unknown {
  return { type: "frame", frame };
}

async function writeGz(path: string, lines: string): Promise<void> {
  await writeFile(path, gzipSync(lines));
}

async function writeGzRecords(path: string, records: unknown[]): Promise<void> {
  await writeGz(path, `${records.map((record) => JSON.stringify(record)).join("\n")}\n`);
}

describe("ReplaySource timing", () => {
  it("replays at 1x by sleeping the frame delta in real time", async () => {
    const path = await tempFile();
    await writeGzRecords(path, [
      header(),
      frameRecord(makeFrame(0)),
      frameRecord({ ...makeFrame(0), sessionTimeSeconds: 1 }),
      frameRecord({ ...makeFrame(0), sessionTimeSeconds: 2 }),
    ]);

    const sleeps: number[] = [];
    const source = new ReplaySource({
      path,
      speed: 1,
      log: spyLogger(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await source.start();

    expect(sleeps).toEqual([1000, 1000]);
  });

  it("scales the delay by the requested speed", async () => {
    const path = await tempFile();
    await writeGzRecords(path, [
      header(),
      frameRecord(makeFrame(0)),
      frameRecord({ ...makeFrame(0), sessionTimeSeconds: 1 }),
      frameRecord({ ...makeFrame(0), sessionTimeSeconds: 2 }),
    ]);

    const sleeps: number[] = [];
    const source = new ReplaySource({
      path,
      speed: 2,
      log: spyLogger(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await source.start();

    expect(sleeps).toEqual([500, 500]);
  });

  it("replays at max speed without waiting and in order", async () => {
    const path = await tempFile();
    const frames = Array.from({ length: 50 }, (_unused, i) => ({
      ...makeFrame(i),
      sessionTimeSeconds: i * 5,
    }));
    await writeGzRecords(path, [header(), ...frames.map(frameRecord)]);

    const sleeps: number[] = [];
    const source = new ReplaySource({
      path,
      speed: "max",
      log: spyLogger(),
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const replayed: Frame[] = [];
    source.onFrame((frame) => replayed.push(frame));
    await source.start();

    expect(sleeps).toEqual([]);
    expect(replayed).toEqual(frames);
  });
});

describe("ReplaySource robustness - acceptance criterion 4", () => {
  it("restores optional Spec 002 session metadata from legacy raw session data", async () => {
    const path = await tempFile();
    const rawSessionData = {
      DriverInfo: {
        DriverCarIdx: 4,
        Drivers: [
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
          { SessionNum: 1, SessionType: "Race", SessionLaps: "50", SessionTime: "unlimited" },
        ],
      },
    };
    const raw = JSON.stringify(rawSessionData);
    const structuredSession = {
      raw,
      driverCarIdx: 4,
      sessions: [
        { sessionNum: 1, sessionType: "Race", sessionLaps: "50", sessionTime: "unlimited" },
      ],
      drivers: [{ carIdx: 4, name: "T. Driver", classId: 2708, className: "GT3" }],
    };
    await writeGzRecords(path, [
      header(2),
      { type: "session", session: { raw } },
      { type: "session", session: structuredSession },
    ]);

    const source = new ReplaySource({ path, speed: "max", log: spyLogger() });
    const replayedSessions: SessionInfo[] = [];
    source.onSession((session) => {
      replayedSessions.push(session);
    });
    await source.start();

    expect(replayedSessions).toHaveLength(2);
    expect(replayedSessions[0]?.driverCarIdx).toBe(4);
    expect(replayedSessions[0]?.sessions).toEqual([
      { sessionNum: 1, sessionType: "Race", sessionLaps: "50", sessionTime: "unlimited" },
    ]);
    expect(replayedSessions[0]?.drivers).toEqual([
      {
        carIdx: 4,
        name: "T. Driver",
        carNumber: "4",
        classId: 2708,
        className: "GT3",
      },
    ]);
    expect(replayedSessions[1]?.drivers).toEqual([
      {
        carIdx: 4,
        name: "T. Driver",
        carNumber: "4",
        classId: 2708,
        className: "GT3",
      },
    ]);
  });

  it("skips an unparseable trailing line with a warning", async () => {
    const path = await tempFile();
    await writeGz(
      path,
      `${JSON.stringify(header())}\n${JSON.stringify(frameRecord(makeFrame(0)))}\n{"type":"frame"`,
    );

    const log = spyLogger();
    const source = new ReplaySource({ path, speed: "max", log });
    const frames: Frame[] = [];
    source.onFrame((frame) => frames.push(frame));
    await source.start();

    expect(frames).toEqual([makeFrame(0)]);
    expect(log.warn).toHaveBeenCalled();
  });

  it("replays the complete prefix of a file truncated mid-write", async () => {
    const frames = Array.from({ length: 100 }, (_unused, i) => makeFrame(i));
    const gzipped = gzipSync(
      `${[header(), ...frames.map(frameRecord)].map((r) => JSON.stringify(r)).join("\n")}\n`,
    );

    const dir = await mkdtemp(join(tmpdir(), "iengineer-trunc-"));
    tempDirs.push(dir);
    const truncatedPath = join(dir, "truncated.jsonl.gz");
    await writeFile(truncatedPath, gzipped.subarray(0, gzipped.length - 20));

    const log = spyLogger();
    const source = new ReplaySource({ path: truncatedPath, speed: "max", log });
    const replayed: Frame[] = [];
    source.onFrame((frame) => replayed.push(frame));
    await source.start();

    expect(replayed.length).toBeGreaterThan(0);
    expect(replayed).toEqual(frames.slice(0, replayed.length));
    expect(log.warn).toHaveBeenCalled();
  });

  it("warns but keeps replaying when the formatVersion differs", async () => {
    const path = await tempFile();
    await writeGzRecords(path, [header(99), frameRecord(makeFrame(0))]);

    const log = spyLogger();
    const source = new ReplaySource({ path, speed: "max", log });
    const frames: Frame[] = [];
    source.onFrame((frame) => frames.push(frame));
    await source.start();

    expect(frames).toHaveLength(1);
    expect(log.warn).toHaveBeenCalled();
  });

  it("emits connecting, live and stopped statuses around a replay", async () => {
    const path = await tempFile();
    await writeGzRecords(path, [header(), frameRecord(makeFrame(0))]);

    const source = new ReplaySource({ path, speed: "max", log: spyLogger() });
    const statuses: SourceStatus[] = [];
    source.onStatus((status) => statuses.push(status));
    await source.start();

    expect(statuses).toEqual([
      { state: "connecting" },
      { state: "live" },
      { state: "stopped" },
    ]);
  });
});
