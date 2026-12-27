import { describe, expect, it } from "vitest";
import { parseRadioTestOptions } from "../radio-test-options";

describe("parseRadioTestOptions", () => {
  it("supports isolated calls and a configurable interruption delay", () => {
    expect(parseRadioTestOptions(["--only", "car-left"])).toEqual({
      only: "car-left",
      delayMs: 2000,
      listDevices: false,
    });
    expect(parseRadioTestOptions(["--delay", "2000"])).toEqual({
      only: undefined,
      delayMs: 2000,
      listDevices: false,
    });
  });

  it("rejects unsupported calls and invalid or inapplicable delays", () => {
    expect(() => parseRadioTestOptions(["--only", "unknown"])).toThrow(/--only/);
    expect(() => parseRadioTestOptions(["--delay=-1"])).toThrow(/non-negative integer/);
    expect(() => parseRadioTestOptions(["--delay", "1.5"])).toThrow(/non-negative integer/);
    expect(() =>
      parseRadioTestOptions(["--only", "car-left", "--delay", "2000"]),
    ).toThrow(/cannot be used with --only/);
  });
});
