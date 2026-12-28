import { parseArgs } from "node:util";
import {
  isRadioBeepPreset,
  isRadioFilterPreset,
  type RadioBeepPreset,
  type RadioFilterPreset,
} from "../voice/radio-filter";

export interface PttLiveOptions {
  listInputDevices: boolean;
  replayPath?: string;
  atSeconds?: number;
  sessionNum?: number;
  filterPreset: RadioFilterPreset;
  beepPreset: RadioBeepPreset;
}

export function parsePttLiveOptions(args: readonly string[]): PttLiveOptions {
  const { values } = parseArgs({
    args: [...args],
    strict: true,
    options: {
      replay: { type: "string" },
      at: { type: "string" },
      session: { type: "string" },
      filter: { type: "string" },
      beep: { type: "string" },
      "list-input-devices": { type: "boolean" },
    },
  });

  const filterPreset = values.filter ?? "medium";
  if (!isRadioFilterPreset(filterPreset)) {
    throw new RangeError("--filter must be light, medium, or heavy");
  }
  const beepPreset = values.beep ?? process.env.IENGINEER_RADIO_BEEP ?? "none";
  if (!isRadioBeepPreset(beepPreset)) {
    throw new RangeError("--beep must be none, single, double, or squelch");
  }

  if (values["list-input-devices"]) {
    return { listInputDevices: true, filterPreset, beepPreset };
  }

  const replayPath = values.replay?.trim();
  if (!replayPath) {
    throw new Error("--replay is required");
  }
  const atSeconds = Number(values.at);
  if (values.at === undefined || !Number.isFinite(atSeconds) || atSeconds < 0) {
    throw new Error("--at must be a nonnegative number of seconds");
  }
  let sessionNum: number | undefined;
  if (values.session !== undefined) {
    sessionNum = Number(values.session);
    if (!Number.isSafeInteger(sessionNum) || sessionNum < 0) {
      throw new Error("--session must be a nonnegative session number");
    }
  }

  return {
    listInputDevices: false,
    replayPath,
    atSeconds,
    ...(sessionNum === undefined ? {} : { sessionNum }),
    filterPreset,
    beepPreset,
  };
}
