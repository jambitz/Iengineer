import type {
  CompletedLapValue,
  EngineState,
  Estimate,
  FastestLapValue,
  GapResult,
  LapsRemainingValue,
  LapsToCatch,
  OrderEntry,
} from "../engine";
import { SESSION_FLAGS_CHECKERED, SESSION_FLAGS_WHITE } from "../contracts";

function show<T>(
  estimate: Estimate<T>,
  format: (value: T) => string,
  includeSampleCount = true,
): string {
  return estimate.status === "ok"
    ? includeSampleCount
      ? `${format(estimate.value)} [${estimate.sampleCount} samples]`
      : format(estimate.value)
    : `unknown (${estimate.reason})`;
}

function carLabel(car: OrderEntry | undefined): string {
  if (car === undefined) {
    return "unknown car";
  }
  return `#${car.carNumber || "unknown"} ${car.driverName ?? "unknown driver"}`;
}

function adjacentCar(state: EngineState, ahead: boolean): OrderEntry | undefined {
  if (state.order.status !== "ok") {
    return undefined;
  }
  const playerIndex = state.order.value.findIndex((entry) => entry.isPlayer);
  if (playerIndex < 0) {
    return undefined;
  }
  return state.order.value[playerIndex + (ahead ? -1 : 1)];
}

function formatGap(
  state: EngineState,
  ahead: boolean,
  estimate: Estimate<GapResult>,
): string {
  const direction = ahead ? "ahead" : "behind";
  const target = adjacentCar(state, ahead);
  return `gap ${direction} ${carLabel(target)}: ${show(
    estimate,
    (value) => `${value.gapSeconds.toFixed(1)} s (${value.lapsApart} laps apart)`,
  )}`;
}

function formatCatch(
  direction: "ahead" | "behind",
  target: OrderEntry | undefined,
  laps: Estimate<LapsToCatch>,
  rate: Estimate<number>,
): string {
  return `catch ${direction} (${carLabel(target)}): ${show(laps, (value) =>
    value.closing
      ? `${value.laps.toFixed(1)} laps to catch (${value.confidence} confidence; before finish: ${value.beforeFinish})`
      : `not closing (${value.confidence} confidence)`,
  )}; closing rate: ${show(rate, (value) => `${value.toFixed(3)} s/lap`)}`;
}

function formatFastest(value: FastestLapValue): string {
  const holder = (car: FastestLapValue["overall"]): string =>
    car === null
      ? "unknown (no valid lap)"
      : `#${car.carNumber || "unknown"} ${car.driverName ?? "unknown driver"} ${car.lapTimeSeconds.toFixed(2)} s`;
  return `overall ${holder(value.overall)}; player class ${holder(value.inPlayerClass)}`;
}

function formatCompletedLap(lap: CompletedLapValue): string {
  const lapTime =
    lap.lapTimeSeconds === null
      ? "unknown (lap time unavailable)"
      : `${lap.lapTimeSeconds.toFixed(2)} s`;
  const reason = lap.reasons.length > 0 ? lap.reasons.join(", ") : "reason unavailable";
  const clean =
    lap.countedAsClean === null
      ? `unknown (${reason})`
      : lap.countedAsClean
        ? "yes"
        : `no (${reason})`;
  return `completed lap ${lap.lap}: ${lapTime}; clean: ${clean}`;
}

function formatLapsRemainingInputs(state: EngineState): string {
  const inputs = state.lapsRemainingInputs;
  const flagNames: string[] = [];
  if (inputs.sessionFlags !== null) {
    if ((inputs.sessionFlags & SESSION_FLAGS_WHITE) !== 0) {
      flagNames.push("white");
    }
    if ((inputs.sessionFlags & SESSION_FLAGS_CHECKERED) !== 0) {
      flagNames.push("checkered");
    }
  }
  const flags =
    inputs.sessionFlags === null
      ? "unknown"
      : `${inputs.sessionFlags} (${flagNames.length > 0 ? flagNames.join("+") : "neither white nor checkered"})`;
  const value = (number: number | null): string =>
    number === null ? "unknown" : Number.isInteger(number) ? String(number) : number.toFixed(2);
  return `laps remaining inputs: session=${inputs.sessionType ?? "unknown"} #${inputs.sessionNum ?? "unknown"}; lap limit=${inputs.sessionLaps ?? "unknown"}; time limit=${inputs.sessionTime ?? "unknown"}; elapsed=${inputs.sessionTimeSeconds.toFixed(2)} s; SessionLapsRemainEx=${value(inputs.sessionLapsRemainEx)}; SessionTimeRemain=${value(inputs.sessionTimeRemainSeconds)} s; SessionFlags=${flags}; leader pace=${value(inputs.leaderPaceSecondsPerLap)} s/lap; leader lap=${value(inputs.leaderCurrentLap)}; leader last lap=${value(inputs.leaderLastLapTimeSeconds)} s`;
}

export function formatLap(state: EngineState): string {
  const completedLap =
    state.completedLap === null ? "no completed lap event" : formatCompletedLap(state.completedLap);
  return [
    completedLap,
    formatGap(state, true, state.gapAhead),
    formatGap(state, false, state.gapBehind),
    formatCatch(
      "ahead",
      adjacentCar(state, true),
      state.lapsToCatch,
      state.closingRateSecondsPerLap,
    ),
    formatCatch(
      "behind",
      adjacentCar(state, false),
      state.lapsToCatchBehind,
      state.closingRateBehindSecondsPerLap,
    ),
    `pace: ${show(state.paceSecondsPerLap, (value) => `${value.toFixed(2)} s/lap`)}${
      state.paceConfidence === null ? "" : ` (${state.paceConfidence} confidence)`
    }`,
    `fuel/lap: ${show(state.fuelPerLap, (value) => `${value.toFixed(2)} L`)}`,
    `fuel laps left: ${show(state.lapsOfFuel, (value) => value.toFixed(1))}`,
    `race laps remaining: ${show(state.lapsRemaining, (value: LapsRemainingValue) =>
      `${value.laps} laps${value.estimated ? ` (estimated${value.confidence === undefined ? "" : `, ${value.confidence} confidence`})` : ""}`,
    )}`,
    formatLapsRemainingInputs(state),
    `fastest lap: ${show(state.fastestLap, formatFastest, false)}`,
  ].join(" | ");
}
