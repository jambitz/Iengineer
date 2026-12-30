import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { createKeyboardPttInput, type PttInput } from "./ptt-input";

export const DEFAULT_PTT_CONFIG_PATH = resolve("ptt.local.json");

/** A button is one bit of one byte in the device's HID input report. */
export const pttBindingSchema = z.object({
  deviceName: z.string().min(1),
  vendorId: z.number().int().nonnegative(),
  productId: z.number().int().nonnegative(),
  reportId: z.number().int().min(0).max(255),
  byteIndex: z.number().int().positive(),
  bitMask: z.number().int().min(1).max(128),
});

export type PttBinding = z.infer<typeof pttBindingSchema>;

export interface HidDeviceInfo {
  path: string;
  name: string;
  vendorId: number;
  productId: number;
}

export interface HidDevice {
  on(event: "data", listener: (report: Buffer) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  close(): void;
}

export interface HidPort {
  devices(): HidDeviceInfo[];
  open(info: HidDeviceInfo): HidDevice;
}

/**
 * Reads raw HID input reports. Unlike DirectInput through SDL, this never asks
 * for exclusive access to the wheel, so the sim keeps force feedback.
 */
export async function loadHidPort(): Promise<HidPort> {
  const module = await import("node-hid");
  const hid = module.default ?? module;
  return {
    devices: () =>
      hid
        .devices()
        // Generic Desktop: joystick, gamepad or multi-axis controller.
        .filter((d) => d.usagePage === 1 && [4, 5, 8].includes(d.usage ?? 0) && d.path !== undefined)
        .map((d) => ({
          path: d.path!,
          name: d.product || "Unnamed controller",
          vendorId: d.vendorId,
          productId: d.productId,
        })),
    open: (info) => new hid.HID(info.path),
  };
}

export async function loadPttBinding(
  configPath = DEFAULT_PTT_CONFIG_PATH,
): Promise<PttBinding | undefined> {
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const parsed = pttBindingSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error("the button binding is outdated or invalid; run `pnpm bind-ptt` again");
  }
  return parsed.data;
}

export async function savePttBinding(
  configPath: string,
  binding: PttBinding,
): Promise<void> {
  const validated = pttBindingSchema.parse(binding);
  await writeFile(configPath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
}

export interface CaptureOptions {
  /** Time used to learn which bytes belong to moving axes. */
  settleMs?: number;
  timeoutMs?: number;
  /** Called when the driver can start pressing the button. */
  onReady?: () => void;
}

/**
 * Resolves with the first button pressed and released twice. Bytes that change
 * while the driver moves wheel and pedals are treated as axes and ignored.
 */
export async function captureButtonBinding(
  port: HidPort,
  { settleMs = 4_000, timeoutMs = 30_000, onReady }: CaptureOptions = {},
): Promise<PttBinding> {
  const infos = port.devices();
  if (infos.length === 0) throw new Error("No wheel or joystick devices detected.");
  const opened: HidDevice[] = [];
  const timers: NodeJS.Timeout[] = [];
  let listening = false;

  try {
    return await new Promise<PttBinding>((resolveBinding, rejectBinding) => {
      for (const info of infos) {
        const last = new Map<number, Buffer>();
        const noisy = new Set<string>();
        const bits = new Map<string, { byteIndex: number; bitMask: number; down: boolean; count: number }>();
        const device = port.open(info);
        opened.push(device);
        device.on("error", (error) => rejectBinding(error));
        device.on("data", (report) => {
          const reportId = report[0] ?? 0;
          const baseline = last.get(reportId);
          if (!listening) {
            if (baseline !== undefined) {
              for (let i = 1; i < report.length; i += 1) {
                if (report[i] !== baseline[i]) noisy.add(`${reportId}:${i}`);
              }
            }
            last.set(reportId, Buffer.from(report));
            return;
          }
          if (baseline === undefined) {
            last.set(reportId, Buffer.from(report));
            return;
          }
          for (let i = 1; i < report.length; i += 1) {
            if (noisy.has(`${reportId}:${i}`)) continue;
            const added = report[i]! & ~baseline[i]!;
            // Exactly one newly set bit looks like a button.
            if (added !== 0 && (added & (added - 1)) === 0) {
              const key = `${reportId}:${i}:${added}`;
              const bit = bits.get(key) ?? { byteIndex: i, bitMask: added, down: false, count: 0 };
              bit.down = true;
              bits.set(key, bit);
            }
          }
          for (const [key, bit] of bits) {
            if (!key.startsWith(`${reportId}:`) || !bit.down) continue;
            if ((report[bit.byteIndex]! & bit.bitMask) !== 0) continue;
            bit.down = false;
            bit.count += 1;
            if (bit.count === 2) {
              resolveBinding({
                deviceName: info.name,
                vendorId: info.vendorId,
                productId: info.productId,
                reportId,
                byteIndex: bit.byteIndex,
                bitMask: bit.bitMask,
              });
            }
          }
        });
      }
      timers.push(
        setTimeout(() => {
          listening = true;
          onReady?.();
        }, settleMs),
        setTimeout(
          () => rejectBinding(new Error("Timed out waiting for two presses of a button.")),
          settleMs + timeoutMs,
        ),
      );
    });
  } finally {
    timers.forEach(clearTimeout);
    opened.forEach((device) => device.close());
  }
}

/** Hold-to-talk on a saved button. Returns `undefined` if the device is not connected. */
export function createHidPttInput(binding: PttBinding, port: HidPort): PttInput | undefined {
  const infos = port
    .devices()
    .filter((d) => d.vendorId === binding.vendorId && d.productId === binding.productId);
  if (infos.length === 0) return undefined;
  const pressHandlers = new Set<() => void>();
  const releaseHandlers = new Set<() => void>();
  let held = false;
  let closed = false;
  const heldByDevice = infos.map(() => false);

  const updateHeld = (): void => {
    const next = heldByDevice.some(Boolean);
    if (closed || next === held) return;
    held = next;
    for (const handler of next ? pressHandlers : releaseHandlers) handler();
  };
  const devices = infos.map((info, index) => {
    const device = port.open(info);
    device.on("data", (report) => {
      if (report[0] !== binding.reportId || report.length <= binding.byteIndex) return;
      heldByDevice[index] = (report[binding.byteIndex]! & binding.bitMask) !== 0;
      updateHeld();
    });
    device.on("error", (error) => {
      console.error(`[ptt] wheel read failed: ${error.message}`);
      heldByDevice[index] = false;
      updateHeld();
    });
    return device;
  });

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
      devices.forEach((device) => device.close());
    },
  };
}

export async function openPreferredPttInput(
  log: (message: string) => void = (message) => console.error(message),
): Promise<{ input: PttInput; mode: "wheel" | "keyboard" }> {
  try {
    const binding = await loadPttBinding();
    if (binding !== undefined) {
      const port = await loadHidPort();
      const wheelInput = createHidPttInput(binding, port);
      if (wheelInput !== undefined) {
        log(`[ptt] wheel button on "${binding.deviceName}" (hold to talk)`);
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
