import { describe, expect, it } from "vitest";
import { parseSpotterOptions } from "../spotter-options";

describe("parseSpotterOptions", () => {
  it("keeps replay log-only at maximum speed unless audio is requested", () => {
    expect(parseSpotterOptions([])).toEqual({ replay: undefined, engineer: false });
    expect(parseSpotterOptions(["--engineer"])).toEqual({ replay: undefined, engineer: true });
    expect(parseSpotterOptions(["--replay", "recording.jsonl.gz"])).toEqual({
      replay: {
        path: "recording.jsonl.gz",
        audio: false,
        speed: "max",
      },
      engineer: false,
    });
    expect(
      parseSpotterOptions(["--replay", "recording.jsonl.gz", "--audio", "--engineer"]),
    ).toEqual({
      replay: {
        path: "recording.jsonl.gz",
        audio: true,
        speed: 1,
      },
      engineer: true,
    });
  });

  it("requires a recording path and replay mode for audio", () => {
    expect(() => parseSpotterOptions(["--replay", "  "])).toThrow(
      "--replay requires a recording path",
    );
    expect(() => parseSpotterOptions(["--audio"])).toThrow(
      "--audio requires --replay <file>",
    );
    expect(() =>
      parseSpotterOptions(["--replay", "recording.jsonl.gz", "--engineer"]),
    ).toThrow("--engineer with --replay requires --audio");
  });
});
