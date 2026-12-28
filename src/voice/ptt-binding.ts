import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { createKeyboardPttInput, type PttInput } from "./ptt-input";

export const DEFAULT_PTT_CONFIG_PATH = resolve("ptt.local.json");

export const pttBindingSchema = z.object({
  deviceName: z.string().min(1),
  deviceGuid: z.string().min(1).optional(),
  buttonIndex: z.number().int().nonnegative(),
});

export type PttBinding = z.infer<typeof pttBindingSchema>;

export interface SdlJoystickDevice {
  id: number;
  name: string;
  guid?: string;
}

export interface SdlJoystickButtonEvent {
  button: number;
}

export interface SdlJoystickInstance {
  readonly device: SdlJoystickDevice;
  readonly buttons: boolean[];
  readonly closed: boolean;
  on(event: "buttonDown", listener: (event: SdlJoystickButtonEvent) => void): this;
  on(event: "buttonUp", listener: (event: SdlJoystickButtonEvent) => void): this;
  off(event: "buttonDown", listener: (event: SdlJoystickButtonEvent) => void): this;
  off(event: "buttonUp", listener: (event: SdlJoystickButtonEvent) => void): this;
  close(): void;
}

export interface SdlJoystickPort {
  readonly devices: SdlJoystickDevice[];
  openDevice(device: SdlJoystickDevice): SdlJoystickInstance;
}

export async function loadSdlJoystickPort(): Promise<SdlJoystickPort> {
  const sdl = await import("@kmamal/sdl");
  return sdl.joystick;
}

export async function loadPttBinding(
  configPath = DEFAULT_PTT_CONFIG_PATH,
): Promise<PttBinding | undefined> {
  try {
    const raw = await readFile(configPath, "utf8");
    return pttBindingSchema.parse(JSON.parse(raw));
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

export async function savePttBinding(
  configPath: string,
  binding: PttBinding,
): Promise<void> {
  const validated = pttBindingSchema.parse(binding);
  await writeFile(configPath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
}

function findMatchingDevice(
  devices: readonly SdlJoystickDevice[],
  binding: PttBinding,
): SdlJoystickDevice | undefined {
  if (binding.deviceGuid !== undefined) {
    const byGuid = devices.find((device) => device.guid === binding.deviceGuid);
    if (byGuid !== undefined) {
      return byGuid;
    }
  }
  return devices.find((device) => device.name === binding.deviceName);
}

/**
 * Listens across all connected joystick/wheel devices and resolves with the first
 * newly pressed button. Buttons already held when capture begins are ignored.
 * Axis motion is never subscribed to.
 */
export async function captureButtonBinding(
  port: SdlJoystickPort,
  timeoutMs = 30_000,
): Promise<PttBinding> {
  const devices = port.devices;
  if (devices.length === 0) {
    throw new Error("No wheel or joystick devices detected.");
  }

  const instances: Array<{
    instance: SdlJoystickInstance;
    initiallyHeld: Set<number>;
    handler: (event: SdlJoystickButtonEvent) => void;
  }> = [];

  try {
    return await new Promise<PttBinding>((resolveBinding, rejectBinding) => {
      const timer = setTimeout(() => {
        rejectBinding(new Error(`Timed out after ${timeoutMs} ms waiting for a button press.`));
      }, timeoutMs);

      for (const device of devices) {
        const instance = port.openDevice(device);
        const initiallyHeld = new Set<number>();
        instance.buttons.forEach((pressed, index) => {
          if (pressed) {
            initiallyHeld.add(index);
          }
        });
        const handler = (event: SdlJoystickButtonEvent): void => {
          if (initiallyHeld.has(event.button)) {
            return;
          }
          clearTimeout(timer);
          resolveBinding({
            deviceName: device.name,
            ...(device.guid === undefined ? {} : { deviceGuid: device.guid }),
            buttonIndex: event.button,
          });
        };
        instance.on("buttonDown", handler);
        instances.push({ instance, initiallyHeld, handler });
      }
    });
  } finally {
    for (const entry of instances) {
      entry.instance.off("buttonDown", entry.handler);
      if (!entry.instance.closed) {
        entry.instance.close();
      }
    }
  }
}

/**
 * Creates a true hold-to-talk `PttInput` bound to a saved wheel/joystick button.
 * Works even while iRacing has focus. Returns `undefined` if the device is not connected.
 */
export function createSdlPttInput(
  binding: PttBinding,
  port: SdlJoystickPort,
): PttInput | undefined {
  const device = findMatchingDevice(port.devices, binding);
  if (device === undefined) {
    return undefined;
  }
  const instance = port.openDevice(device);
  const pressHandlers = new Set<() => void>();
  const releaseHandlers = new Set<() => void>();
  let closed = false;

  const onDown = (event: SdlJoystickButtonEvent): void => {
    if (event.button !== binding.buttonIndex) return;
    for (const handler of pressHandlers) {
      handler();
    }
  };
  const onUp = (event: SdlJoystickButtonEvent): void => {
    if (event.button !== binding.buttonIndex) return;
    for (const handler of releaseHandlers) {
      handler();
    }
  };

  instance.on("buttonDown", onDown);
  instance.on("buttonUp", onUp);

  return {
    onPress(handler) {
      pressHandlers.add(handler);
    },
    onRelease(handler) {
      releaseHandlers.add(handler);
    },
    close() {
      if (closed) return;
      closed = true;
      instance.off("buttonDown", onDown);
      instance.off("buttonUp", onUp);
      if (!instance.closed) {
        instance.close();
      }
    },
  };
}

export async function openPreferredPttInput(
  log: (message: string) => void = (message) => console.error(message),
): Promise<{ input: PttInput; mode: "wheel" | "keyboard" }> {
  try {
    const binding = await loadPttBinding();
    if (binding !== undefined) {
      const port = await loadSdlJoystickPort();
      const wheelInput = createSdlPttInput(binding, port);
      if (wheelInput !== undefined) {
        log(`[ptt] wheel button ${binding.buttonIndex} on "${binding.deviceName}" (hold to talk)`);
        return { input: wheelInput, mode: "wheel" };
      }
      log(
        `[ptt] warning: bound device "${binding.deviceName}" not found; falling back to keyboard.`,
      );
    }
  } catch (error: unknown) {
    log(
      `[ptt] warning: failed to initialize wheel PTT (${
        error instanceof Error ? error.message : String(error)
      }); falling back to keyboard.`,
    );
  }
  return { input: createKeyboardPttInput(), mode: "keyboard" };
}
