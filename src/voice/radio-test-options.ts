import { parseArgs } from "node:util";

export type RadioTestCall = "car-left" | "gap-update";

export interface RadioTestOptions {
  only: RadioTestCall | undefined;
  delayMs: number;
  listDevices: boolean;
}

const DEFAULT_INTERRUPT_DELAY_MS = 2000;

export function parseRadioTestOptions(args: readonly string[]): RadioTestOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      only: { type: "string" },
      delay: { type: "string" },
      "list-devices": { type: "boolean" },
    },
    strict: true,
  });

  const only = values.only;
  if (only !== undefined && only !== "car-left" && only !== "gap-update") {
    throw new RangeError("--only must be car-left or gap-update");
  }
  if (only !== undefined && values.delay !== undefined) {
    throw new RangeError("--delay cannot be used with --only");
  }

  let delayMs = DEFAULT_INTERRUPT_DELAY_MS;
  if (values.delay !== undefined) {
    if (!/^\d+$/.test(values.delay)) {
      throw new RangeError("--delay must be a non-negative integer number of milliseconds");
    }
    delayMs = Number(values.delay);
    if (!Number.isSafeInteger(delayMs)) {
      throw new RangeError("--delay must be a non-negative integer number of milliseconds");
    }
  }

  return {
    only,
    delayMs,
    listDevices: values["list-devices"] ?? false,
  };
}
