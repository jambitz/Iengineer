import { parseArgs } from "node:util";

export interface SpotterReplayOptions {
  path: string;
  audio: boolean;
  speed: 1 | "max";
}

export interface SpotterOptions {
  replay: SpotterReplayOptions | undefined;
}

export function parseSpotterOptions(args: readonly string[]): SpotterOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      replay: { type: "string" },
      audio: { type: "boolean" },
    },
    strict: true,
  });
  const replayPath = values.replay;
  const audio = values.audio ?? false;

  if (replayPath !== undefined && replayPath.trim() === "") {
    throw new RangeError("--replay requires a recording path");
  }
  if (audio && replayPath === undefined) {
    throw new RangeError("--audio requires --replay <file>");
  }
  if (replayPath === undefined) {
    return { replay: undefined };
  }

  return {
    replay: {
      path: replayPath,
      audio,
      speed: audio ? 1 : "max",
    },
  };
}
