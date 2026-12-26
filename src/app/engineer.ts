import { parseArgs } from "node:util";
import type { SessionInfo } from "../contracts";
import { createEngine } from "../engine";
import { ReplaySource } from "../telemetry";
import { formatLap } from "./engineer-output";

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
    if (state.completedLap !== null) {
      reportedLap = frame.player.lap;
      console.log(formatLap(state));
    } else if (
      (frame.playerCarIdx === null || frame.playerCarIdx === undefined) &&
      (session?.driverCarIdx === null || session?.driverCarIdx === undefined) &&
      frame.player.lap !== null
    ) {
      if (reportedLap === null) {
        reportedLap = frame.player.lap;
      } else if (frame.player.lap > reportedLap) {
        const completedLap = {
          lap: reportedLap,
          lapTimeSeconds: null,
          countedAsClean: null,
          reasons: ["player car index unavailable", "lap time unavailable"],
        };
        reportedLap = frame.player.lap;
        console.log(formatLap({ ...state, completedLap }));
      }
    }
  });

  await source.start();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
