import { describe, expect, it } from "vitest";
import { parseAskLiveOptions } from "../ask-live-options";

describe("parseAskLiveOptions", () => {
  it("parses required and optional flags with defaults", () => {
    expect(
      parseAskLiveOptions([
        "--replay",
        "fixtures/ff1600-race.jsonl.gz",
        "--at",
        "120",
        "How is my fuel?",
      ]),
    ).toEqual({
      replayPath: "fixtures/ff1600-race.jsonl.gz",
      atSeconds: 120,
      filterPreset: "medium",
      beepPreset: "none",
      noAudio: false,
      question: "How is my fuel?",
    });
  });

  it("parses session, filter, beep, and no-audio options", () => {
    expect(
      parseAskLiveOptions([
        "--replay=fixtures/ff1600-race.jsonl.gz",
        "--at=90.5",
        "--session",
        "2",
        "--filter",
        "heavy",
        "--beep",
        "double",
        "--no-audio",
        "What is the gap?",
      ]),
    ).toEqual({
      replayPath: "fixtures/ff1600-race.jsonl.gz",
      atSeconds: 90.5,
      sessionNum: 2,
      filterPreset: "heavy",
      beepPreset: "double",
      noAudio: true,
      question: "What is the gap?",
    });
  });

  it("rejects invalid filter, beep, or missing question", () => {
    expect(() =>
      parseAskLiveOptions(["--replay", "a.gz", "--at", "10", "--filter", "ultra", "hi"]),
    ).toThrow(/--filter/);
    expect(() =>
      parseAskLiveOptions(["--replay", "a.gz", "--at", "10", "--beep", "gong", "hi"]),
    ).toThrow(/--beep/);
    expect(() =>
      parseAskLiveOptions(["--replay", "a.gz", "--at", "10"]),
    ).toThrow(/question/);
  });
});
