import { parseArgs } from "node:util";

export interface SpotterReplayOptions {
  path: string;
  audio: boolean;
  speed: 1 | "max";
}

export interface SpotterOptions {
  replay: SpotterReplayOptions | undefined;
  engineer: boolean;
}

export function parseSpotterOptions(args: readonly string[]): SpotterOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      replay: { type: "string" },
      audio: { type: "boolean" },
      engineer: { type: "boolean" },
    },
    strict: true,
  });
  const replayPath = values.replay;
  const audio = values.audio ?? false;
  const engineer = values.engineer ?? false;

  if (replayPath !== undefined && replayPath.trim() === "") {
    throw new RangeError("--replay requires a recording path");
  }
  if (audio && replayPath === undefined) {
    throw new RangeError("--audio requires --replay <file>");
  }
  if (engineer && replayPath !== undefined && !audio) {
    throw new RangeError("--engineer with --replay requires --audio");
  }
  if (replayPath === undefined) {
    return { replay: undefined, engineer };
  }

  return {
    replay: {
      path: replayPath,
      audio,
      speed: audio ? 1 : "max",
    },
    engineer,
  };
}
