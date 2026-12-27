import { parseArgs } from "node:util";
import {
  isRadioBeepPreset,
  isRadioFilterPreset,
  type RadioBeepPreset,
  type RadioFilterPreset,
} from "../voice/radio-filter";

export interface AskLiveOptions {
  replayPath: string;
  atSeconds: number;
  sessionNum?: number;
  filterPreset: RadioFilterPreset;
  beepPreset: RadioBeepPreset;
  noAudio: boolean;
  question: string;
}

export function parseAskLiveOptions(args: readonly string[]): AskLiveOptions {
  const singleValueOptions = [
    "--replay",
    "--at",
    "--session",
    "--filter",
    "--beep",
  ] as const;
  for (const optionName of singleValueOptions) {
    const occurrences = args.filter(
      (argument) =>
        argument === optionName || argument.startsWith(`${optionName}=`),
    ).length;
    if (occurrences > 1) {
      throw new Error(`${optionName} may only be specified once`);
    }
  }

  const { values, positionals } = parseArgs({
    args: [...args],
    allowPositionals: true,
    strict: true,
    options: {
      replay: { type: "string" },
      at: { type: "string" },
      session: { type: "string" },
      filter: { type: "string" },
      beep: { type: "string" },
      "no-audio": { type: "boolean" },
    },
  });

  const replayPath = values.replay?.trim();
  if (!replayPath) {
    throw new Error("--replay is required");
  }

  const atSeconds = Number(values.at);
  if (values.at === undefined || !Number.isFinite(atSeconds) || atSeconds < 0) {
    throw new Error("--at must be a nonnegative number of seconds");
  }

  let sessionNum: number | undefined;
  if (values.session !== undefined) {
    sessionNum = Number(values.session);
    if (!Number.isSafeInteger(sessionNum) || sessionNum < 0) {
      throw new Error("--session must be a nonnegative session number");
    }
  }

  const filterPreset = values.filter ?? "medium";
  if (!isRadioFilterPreset(filterPreset)) {
    throw new RangeError("--filter must be light, medium, or heavy");
  }

  const beepPreset = values.beep ?? process.env.IENGINEER_RADIO_BEEP ?? "none";
  if (!isRadioBeepPreset(beepPreset)) {
    throw new RangeError("--beep must be none, single, double, or squelch");
  }

  const question = positionals.join(" ").trim();
  if (question.length === 0) {
    throw new Error("a question is required");
  }

  return {
    replayPath,
    atSeconds,
    ...(sessionNum === undefined ? {} : { sessionNum }),
    filterPreset,
    beepPreset,
    noAudio: values["no-audio"] ?? false,
    question,
  };
}
