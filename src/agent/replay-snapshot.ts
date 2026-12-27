import type { Frame, SessionInfo } from "../contracts";
import { ReplaySource } from "../telemetry";
import { createEngine, type Engine, type EngineState } from "../engine";
import type { ReplaySpeed } from "../telemetry/replay-source";

export interface ReplaySessionRange {
  occurrence: number;
  sessionNum: number | null;
  startSeconds: number;
  endSeconds: number;
}

export interface ReplayPassSource {
  onFrame(callback: (frame: Frame) => void): void;
  onSession(callback: (session: SessionInfo) => void): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export type ReplaySourceFactory = (
  path: string,
  speed: ReplaySpeed,
) => ReplayPassSource;

export interface ReplaySnapshot {
  frame: Frame;
  engineState: EngineState;
  sessionInfo?: SessionInfo;
  requestedAtSeconds: number;
  snapshotAgeMs: number;
  sessionRange: ReplaySessionRange;
}

export interface ReadReplaySnapshotOptions {
  path: string;
  atSeconds: number;
  sessionNum?: number;
}

interface ReplaySnapshotDependencies {
  createSource?: ReplaySourceFactory;
  createEngine?: () => Engine;
}

const defaultSourceFactory: ReplaySourceFactory = (path, speed) =>
  new ReplaySource({ path, speed });

function isNewOccurrence(
  previousSessionNum: number | null | undefined,
  previousTimeSeconds: number | undefined,
  frame: Frame,
): boolean {
  return (
    previousSessionNum === undefined ||
    (frame.sessionNum ?? null) !== previousSessionNum ||
    (previousTimeSeconds !== undefined &&
      frame.sessionTimeSeconds < previousTimeSeconds)
  );
}

function describeRange(range: ReplaySessionRange): string {
  const session =
    range.sessionNum === null ? "unknown" : String(range.sessionNum);
  return (
    `session=${session} occurrence=${range.occurrence + 1} ` +
    `range=${range.startSeconds.toFixed(3)}-${range.endSeconds.toFixed(3)}s`
  );
}

export async function indexReplaySessions(
  path: string,
  createSource: ReplaySourceFactory = defaultSourceFactory,
): Promise<ReplaySessionRange[]> {
  const source = createSource(path, "max");
  const ranges: ReplaySessionRange[] = [];
  let previousSessionNum: number | null | undefined;
  let previousTimeSeconds: number | undefined;

  source.onFrame((frame) => {
    if (isNewOccurrence(previousSessionNum, previousTimeSeconds, frame)) {
      ranges.push({
        occurrence: ranges.length,
        sessionNum: frame.sessionNum ?? null,
        startSeconds: frame.sessionTimeSeconds,
        endSeconds: frame.sessionTimeSeconds,
      });
    } else {
      const current = ranges.at(-1);
      if (current === undefined) {
        throw new Error("replay session index lost its current range");
      }
      current.endSeconds = frame.sessionTimeSeconds;
    }
    previousSessionNum = frame.sessionNum ?? null;
    previousTimeSeconds = frame.sessionTimeSeconds;
  });
  await source.start();
  return ranges;
}

export function selectReplaySession(
  ranges: readonly ReplaySessionRange[],
  atSeconds: number,
  sessionNum?: number,
): ReplaySessionRange {
  const matchingTime = ranges.filter(
    (range) =>
      atSeconds >= range.startSeconds && atSeconds <= range.endSeconds,
  );
  const candidates =
    sessionNum === undefined
      ? matchingTime
      : matchingTime.filter((range) => range.sessionNum === sessionNum);

  if (candidates.length === 1) {
    const selected = candidates[0];
    if (selected === undefined) {
      throw new Error("replay session selection failed");
    }
    return selected;
  }

  const available = ranges.map(describeRange).join("\n");
  if (candidates.length > 1) {
    const matches = candidates.map(describeRange).join("\n");
    throw new Error(
      `--at ${atSeconds} exists in multiple sessions; specify --session:\n${matches}`,
    );
  }
  const selectedSession =
    sessionNum === undefined ? "" : ` for --session ${sessionNum}`;
  throw new Error(
    `no session${selectedSession} contains --at ${atSeconds}` +
      (available.length === 0 ? "" : `\nAvailable sessions:\n${available}`),
  );
}

export async function readReplaySnapshot(
  options: ReadReplaySnapshotOptions,
  dependencies: ReplaySnapshotDependencies = {},
): Promise<ReplaySnapshot> {
  if (!Number.isFinite(options.atSeconds) || options.atSeconds < 0) {
    throw new RangeError("--at must be a nonnegative number of seconds");
  }
  const createSource = dependencies.createSource ?? defaultSourceFactory;
  const ranges = await indexReplaySessions(options.path, createSource);
  const sessionRange = selectReplaySession(
    ranges,
    options.atSeconds,
    options.sessionNum,
  );
  const source = createSource(options.path, "max");
  const engine = (dependencies.createEngine ?? createEngine)();
  let sessionInfo: SessionInfo | undefined;
  let frameOccurrence = -1;
  let previousSessionNum: number | null | undefined;
  let previousTimeSeconds: number | undefined;
  let snapshot:
    | { frame: Frame; engineState: EngineState; sessionInfo?: SessionInfo }
    | undefined;

  source.onSession((session) => {
    sessionInfo = session;
  });
  source.onFrame((frame) => {
    if (isNewOccurrence(previousSessionNum, previousTimeSeconds, frame)) {
      frameOccurrence += 1;
    }
    previousSessionNum = frame.sessionNum ?? null;
    previousTimeSeconds = frame.sessionTimeSeconds;

    if (frameOccurrence < sessionRange.occurrence) {
      return;
    }
    if (frameOccurrence > sessionRange.occurrence) {
      void source.stop();
      return;
    }
    if (frame.sessionTimeSeconds > options.atSeconds) {
      void source.stop();
      return;
    }

    const engineState =
      sessionInfo === undefined
        ? engine.update(frame)
        : engine.update(frame, sessionInfo);
    snapshot = {
      frame,
      engineState,
      ...(sessionInfo === undefined ? {} : { sessionInfo }),
    };
  });
  await source.start();

  if (snapshot === undefined) {
    throw new Error(
      `no frame at or before --at ${options.atSeconds} in ${describeRange(sessionRange)}`,
    );
  }
  return {
    ...snapshot,
    requestedAtSeconds: options.atSeconds,
    snapshotAgeMs: Math.round(
      (options.atSeconds - snapshot.frame.sessionTimeSeconds) * 1000,
    ),
    sessionRange,
  };
}
