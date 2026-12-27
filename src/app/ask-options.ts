import { parseArgs } from "node:util";

export interface AskOptions {
  replayPath: string;
  atSeconds: number;
  sessionNum?: number;
  question: string;
}

export function parseAskOptions(args: readonly string[]): AskOptions {
  const optionNames = ["--replay", "--at", "--session"] as const;
  for (const optionName of optionNames) {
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

  const question = positionals.join(" ").trim();
  if (question.length === 0) {
    throw new Error("a question is required");
  }

  return {
    replayPath,
    atSeconds,
    ...(sessionNum === undefined ? {} : { sessionNum }),
    question,
  };
}
