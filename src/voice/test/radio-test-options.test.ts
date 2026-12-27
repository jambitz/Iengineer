import { describe, expect, it } from "vitest";
import { parseRadioTestOptions } from "../radio-test-options";

describe("parseRadioTestOptions", () => {
  it("supports isolated calls and a configurable interruption delay", () => {
    expect(parseRadioTestOptions(["--only", "car-left"])).toEqual({
      only: "car-left",
      delayMs: 2000,
      listDevices: false,
      filterPreset: "medium",
      beepPreset: "none",
    });
    expect(parseRadioTestOptions(["--delay", "2000"])).toEqual({
      only: undefined,
      delayMs: 2000,
      listDevices: false,
      filterPreset: "medium",
      beepPreset: "none",
    });
  });

  it("selects filter and beep presets", () => {
    expect(
      parseRadioTestOptions(["--filter", "heavy", "--beep", "double"]),
    ).toEqual({
      only: undefined,
      delayMs: 2000,
      listDevices: false,
      filterPreset: "heavy",
      beepPreset: "double",
    });
  });

  it("allows disabling both radio beeps explicitly", () => {
    expect(parseRadioTestOptions(["--beep", "none"]).beepPreset).toBe("none");
  });

  it("rejects unsupported calls and invalid or inapplicable delays", () => {
    expect(() => parseRadioTestOptions(["--only", "unknown"])).toThrow(/--only/);
    expect(() => parseRadioTestOptions(["--filter", "extreme"])).toThrow(/--filter/);
    expect(() => parseRadioTestOptions(["--beep", "alarm"])).toThrow(/--beep/);
    expect(() => parseRadioTestOptions(["--delay=-1"])).toThrow(/non-negative integer/);
    expect(() => parseRadioTestOptions(["--delay", "1.5"])).toThrow(/non-negative integer/);
    expect(() =>
      parseRadioTestOptions(["--only", "car-left", "--delay", "2000"]),
    ).toThrow(/cannot be used with --only/);
  });
});
