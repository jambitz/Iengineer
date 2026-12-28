import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  captureButtonBinding,
  createHidPttInput,
  loadPttBinding,
  savePttBinding,
  type HidDevice,
  type HidPort,
  type PttBinding,
} from "../ptt-binding";

const info = { path: "p1", name: "R3 Racing Wheel", vendorId: 0x346e, productId: 5 };
const binding: PttBinding = {
  deviceName: info.name,
  vendorId: info.vendorId,
  productId: info.productId,
  reportId: 1,
  byteIndex: 3,
  bitMask: 4,
};
/** report id, axis byte, button bytes */
const report = (axis: number, buttons = 0, more = 0) => Buffer.from([1, axis, more, buttons]);

function fakePort() {
  let emit: (data: Buffer) => void = () => undefined;
  const close = vi.fn();
  const device: HidDevice = {
    on(event: string, listener: (value: never) => void) {
      if (event === "data") emit = listener as (data: Buffer) => void;
    },
    close,
  };
  const port: HidPort = { devices: () => [info], open: () => device };
  return { port, close, send: (data: Buffer) => emit(data) };
}

describe("captureButtonBinding", () => {
  afterEach(() => vi.useRealTimers());

  it("ignores moving axes and binds a button pressed twice", async () => {
    vi.useFakeTimers();
    const wheel = fakePort();
    const result = captureButtonBinding(wheel.port, { settleMs: 100 });
    wheel.send(report(10));
    wheel.send(report(200));
    await vi.advanceTimersByTimeAsync(100);
    for (const axis of [1, 0, 1, 0]) wheel.send(report(axis));
    wheel.send(report(0, 4));
    wheel.send(report(0, 0));
    wheel.send(report(0, 4));
    wheel.send(report(0, 0));
    await expect(result).resolves.toEqual(binding);
    expect(wheel.close).toHaveBeenCalled();
  });

  it("times out and closes the device when nothing is pressed", async () => {
    vi.useFakeTimers();
    const wheel = fakePort();
    const result = expect(
      captureButtonBinding(wheel.port, { settleMs: 10, timeoutMs: 10 }),
    ).rejects.toThrow("Timed out");
    await vi.advanceTimersByTimeAsync(20);
    await result;
    expect(wheel.close).toHaveBeenCalled();
  });
});

describe("createHidPttInput", () => {
  it("emits one press and one release for a held button", () => {
    const wheel = fakePort();
    const input = createHidPttInput(binding, wheel.port)!;
    const press = vi.fn();
    const release = vi.fn();
    input.onPress(press);
    input.onRelease(release);
    for (const buttons of [0, 4, 4, 6, 0, 0]) wheel.send(report(9, buttons));
    wheel.send(Buffer.from([2, 0, 0, 4]));
    expect(press).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    input.close();
    expect(wheel.close).toHaveBeenCalled();
  });

  it("returns undefined when the wheel is not connected", () => {
    const port: HidPort = { devices: () => [], open: () => fakePort().port.open(info) };
    expect(createHidPttInput(binding, port)).toBeUndefined();
  });
});

describe("binding file", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "iengineer-ptt-"));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("saves and reloads a binding", async () => {
    const path = join(directory, "ptt.local.json");
    expect(await loadPttBinding(path)).toBeUndefined();
    await savePttBinding(path, binding);
    expect(await loadPttBinding(path)).toEqual(binding);
  });

  it("asks to bind again when the file has the old SDL format", async () => {
    const path = join(directory, "ptt.local.json");
    await writeFile(path, JSON.stringify({ deviceName: "R3", buttonIndex: 2 }));
    await expect(loadPttBinding(path)).rejects.toThrow("pnpm bind-ptt");
  });
});
