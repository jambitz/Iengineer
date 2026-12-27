import { describe, expect, it } from "vitest";
import { parseAskOptions } from "../ask-options";

describe("parseAskOptions", () => {
  it("parses replay path, timestamp, optional session, and question", () => {
    expect(
      parseAskOptions([
        "--replay",
        "fixtures/race.jsonl.gz",
        "--at",
        "72.5",
        "--session",
        "3",
        "What's my gap?",
      ]),
    ).toEqual({
      replayPath: "fixtures/race.jsonl.gz",
      atSeconds: 72.5,
      sessionNum: 3,
      question: "What's my gap?",
    });
  });

  it("requires a replay, a nonnegative time, and a question", () => {
    expect(() => parseAskOptions(["--at", "10", "question"])).toThrow("--replay");
    expect(() =>
      parseAskOptions(["--replay", "race.gz", "--at", "-1", "question"]),
    ).toThrow("--at");
    expect(() =>
      parseAskOptions(["--replay", "race.gz", "--at", "10"]),
    ).toThrow("question");
  });

  it("rejects malformed or repeated session selectors", () => {
    expect(() =>
      parseAskOptions([
        "--replay",
        "race.gz",
        "--at",
        "10",
        "--session",
        "1.5",
        "question",
      ]),
    ).toThrow("--session");
    expect(() =>
      parseAskOptions([
        "--replay",
        "race.gz",
        "--at",
        "10",
        "--session",
        "1",
        "--session",
        "2",
        "question",
      ]),
    ).toThrow("--session");
  });
});
