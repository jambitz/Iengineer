import { parseArgs } from "node:util";
import type { SessionInfo } from "../contracts";
import { createEngine, type EngineState, type Estimate } from "../engine";
import { ReplaySource } from "../telemetry";

function show<T>(estimate: Estimate<T>, format: (value: T) => string): string {
  return estimate.status === "ok" ? format(estimate.value) : "-";
}

function formatLap(lap: number, state: EngineState): string {
  const gapAhead = show(state.gapAhead, (value) => `${value.gapSeconds.toFixed(1)}s`);
  const gapBehind = show(state.gapBehind, (value) => `${value.gapSeconds.toFixed(1)}s`);
  const pace = show(state.paceSecondsPerLap, (value) => `${value.toFixed(2)}s`);
  const catchEstimate = show(state.lapsToCatch, (value) =>
    value.closing ? `${value.laps.toFixed(1)} laps` : "not closing",
  );
  const fuelPerLap = show(state.fuelPerLap, (value) => `${value.toFixed(2)} L/lap`);
  const lapsOfFuel = show(state.lapsOfFuel, (value) => value.toFixed(1));

  return `lap ${lap}  gap ahead ${gapAhead}  gap behind ${gapBehind}  pace ${pace}  catch ${catchEstimate}  fuel ${fuelPerLap}  ${lapsOfFuel} laps left`;
}

async function main(): Promise<void> {
  const { positionals } = parseArgs({ allowPositionals: true });
  const file = positionals[0];
  if (file === undefined) {
    console.error("usage: pnpm engine <recording>");
    process.exitCode = 1;
    return;
  }

  const source = new ReplaySource({ path: file, speed: "max" });
  const engine = createEngine();

  let session: SessionInfo | undefined;
  let reportedLap: number | null = null;

  source.onSession((next) => {
    session = next;
  });

  source.onFrame((frame) => {
    const state = session === undefined ? engine.update(frame) : engine.update(frame, session);
    const lap = frame.player.lap;
    if (lap !== null && (reportedLap === null || lap > reportedLap)) {
      reportedLap = lap;
      console.log(formatLap(lap, state));
    }
  });

  await source.start();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
