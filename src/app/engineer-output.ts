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

function show<T>(estimate: Estimate<T>, format: (value: T) => string): string {
  return estimate.status === "ok"
    ? `${format(estimate.value)} [${estimate.sampleCount} samples]`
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
      ? `${value.laps.toFixed(1)} laps to catch (before finish: ${value.beforeFinish})`
      : "not closing",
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
    `pace: ${show(state.paceSecondsPerLap, (value) => `${value.toFixed(2)} s/lap`)}`,
    `fuel/lap: ${show(state.fuelPerLap, (value) => `${value.toFixed(2)} L`)}`,
    `fuel laps left: ${show(state.lapsOfFuel, (value) => value.toFixed(1))}`,
    `race laps remaining: ${show(state.lapsRemaining, (value: LapsRemainingValue) =>
      `${value.laps} laps${value.estimated ? " (estimated)" : ""}`,
    )}`,
    `fastest lap: ${show(state.fastestLap, formatFastest)}`,
  ].join(" | ");
}
