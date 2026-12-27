import { describe, expect, it } from "vitest";
import { ClearCallDebouncer } from "../clear-debouncer";

describe("ClearCallDebouncer", () => {
  it("emits clear once after a side call remains clear for 250 ms", () => {
    const debouncer = new ClearCallDebouncer();

    expect(debouncer.update("clear", 0)).toBe(false);
    expect(debouncer.update("side", 10)).toBe(false);
    expect(debouncer.update("clear", 100)).toBe(false);
    expect(debouncer.update("clear", 349)).toBe(false);
    expect(debouncer.update("clear", 350)).toBe(true);
    expect(debouncer.update("clear", 400)).toBe(false);
  });

  it("restarts the clear timer when side status flickers", () => {
    const debouncer = new ClearCallDebouncer();

    debouncer.update("side", 0);
    debouncer.update("clear", 100);
    debouncer.update("side", 200);
    expect(debouncer.update("clear", 300)).toBe(false);
    expect(debouncer.update("clear", 549)).toBe(false);
    expect(debouncer.update("clear", 550)).toBe(true);
  });
});
