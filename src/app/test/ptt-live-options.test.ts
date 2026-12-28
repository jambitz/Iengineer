import { describe, expect, it } from "vitest";
import { parsePttLiveOptions } from "../ptt-live-options";

describe("parsePttLiveOptions", () => {
  it("parses --list-input-devices without requiring replay", () => {
    expect(parsePttLiveOptions(["--list-input-devices"])).toEqual({
      listInputDevices: true,
      filterPreset: "medium",
      beepPreset: "none",
    });
  });

  it("parses replay options with defaults", () => {
    expect(
      parsePttLiveOptions(["--replay", "fixtures/ff1600-race.jsonl.gz", "--at", "120"]),
    ).toEqual({
      listInputDevices: false,
      replayPath: "fixtures/ff1600-race.jsonl.gz",
      atSeconds: 120,
      filterPreset: "medium",
      beepPreset: "none",
    });
  });

  it("rejects invalid filter or missing --at", () => {
    expect(() =>
      parsePttLiveOptions(["--replay", "a.gz", "--at", "10", "--filter", "bad"]),
    ).toThrow(/--filter/);
    expect(() => parsePttLiveOptions(["--replay", "a.gz"])).toThrow(/--at/);
  });
});
