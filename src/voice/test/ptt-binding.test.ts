import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureButtonBinding,
  createSdlPttInput,
  loadPttBinding,
  savePttBinding,
  type SdlJoystickDevice,
  type SdlJoystickInstance,
  type SdlJoystickPort,
} from "../ptt-binding";

function createFakeDevice(
  device: SdlJoystickDevice,
  initialButtons: boolean[] = [],
) {
  const downHandlers = new Set<(event: { button: number }) => void>();
  const upHandlers = new Set<(event: { button: number }) => void>();
  const close = vi.fn();
  const instance: SdlJoystickInstance = {
    device,
    buttons: initialButtons,
    closed: false,
    on(event, handler) {
      if (event === "buttonDown") downHandlers.add(handler);
      if (event === "buttonUp") upHandlers.add(handler);
      return instance;
    },
    off(event, handler) {
      if (event === "buttonDown") downHandlers.delete(handler);
      if (event === "buttonUp") upHandlers.delete(handler);
      return instance;
    },
    close,
  };
  return {
    instance,
    close,
    emitDown: (button: number) => {
      for (const handler of downHandlers) handler({ button });
    },
    emitUp: (button: number) => {
      for (const handler of upHandlers) handler({ button });
    },
  };
}

describe("ptt-binding config", () => {
  let directory: string | undefined;

  afterEach(async () => {
    if (directory !== undefined) {
      await rm(directory, { recursive: true, force: true });
      directory = undefined;
    }
  });

  it("saves and reloads a wheel button binding", async () => {
    directory = await mkdtemp(join(tmpdir(), "iengineer-ptt-"));
    const configPath = join(directory, "ptt.local.json");
    const binding = {
      deviceName: "Moza R9",
      deviceGuid: "03000000abcd1234",
      buttonIndex: 7,
    };

    await savePttBinding(configPath, binding);
    expect(await loadPttBinding(configPath)).toEqual(binding);
    expect(await loadPttBinding(join(directory, "missing.json"))).toBeUndefined();
  });
});

describe("captureButtonBinding", () => {
  it("ignores buttons already held at start and captures the first newly pressed button", async () => {
    const devA = createFakeDevice(
      { id: 1, name: "Moza R9", guid: "guid-a" },
      [true, false, false],
    );
    const port: SdlJoystickPort = {
      devices: [devA.instance.device],
      openDevice: () => devA.instance,
    };

    const bindingPromise = captureButtonBinding(port, 2000);
    // Button 0 was already held at start — must be ignored.
    devA.emitDown(0);
    // Button 2 is newly pressed — must win.
    devA.emitDown(2);

    const binding = await bindingPromise;
    expect(binding).toEqual({
      deviceName: "Moza R9",
      deviceGuid: "guid-a",
      buttonIndex: 2,
    });
    expect(devA.close).toHaveBeenCalledTimes(1);
  });
});

describe("createSdlPttInput", () => {
  it("emits press and release only for the bound button and ignores other buttons", () => {
    const dev = createFakeDevice({ id: 2, name: "Fanatec CSL", guid: "guid-fanatec" });
    const port: SdlJoystickPort = {
      devices: [dev.instance.device],
      openDevice: () => dev.instance,
    };
    const onPress = vi.fn();
    const onRelease = vi.fn();

    const ptt = createSdlPttInput(
      { deviceName: "Fanatec CSL", deviceGuid: "guid-fanatec", buttonIndex: 5 },
      port,
    );
    expect(ptt).toBeDefined();
    ptt!.onPress(onPress);
    ptt!.onRelease(onRelease);

    dev.emitDown(3);
    dev.emitUp(3);
    expect(onPress).not.toHaveBeenCalled();
    expect(onRelease).not.toHaveBeenCalled();

    dev.emitDown(5);
    dev.emitUp(5);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onRelease).toHaveBeenCalledTimes(1);

    ptt!.close();
    expect(dev.close).toHaveBeenCalledTimes(1);
  });

  it("returns undefined when the bound device is not connected", () => {
    const port: SdlJoystickPort = {
      devices: [{ id: 1, name: "Other Wheel", guid: "other-guid" }],
      openDevice: () => {
        throw new Error("should not open unrelated device");
      },
    };
    expect(
      createSdlPttInput(
        { deviceName: "Missing Wheel", deviceGuid: "missing-guid", buttonIndex: 1 },
        port,
      ),
    ).toBeUndefined();
  });
});
