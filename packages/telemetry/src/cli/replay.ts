import { parseArgs } from "node:util";
import { ReplaySource, type ReplaySpeed } from "../replay-source";

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { speed: { type: "string" } },
  });

  const file = positionals[0];
  if (file === undefined) {
    console.error("usage: pnpm replay <file> [--speed max]");
    process.exitCode = 1;
    return;
  }

  const speed: ReplaySpeed = parseSpeed(values.speed);
  const source = new ReplaySource({ path: file, speed });

  let frames = 0;
  source.onFrame(() => {
    frames += 1;
  });

  await source.start();
  console.error(`[replay] replayed ${frames} frames from ${file}`);
}

function parseSpeed(raw: string | undefined): ReplaySpeed {
  if (raw === undefined) {
    return 1;
  }
  if (raw === "max") {
    return "max";
  }
  const numeric = Number(raw);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    console.error(`invalid --speed "${raw}", using 1x`);
    return 1;
  }
  return numeric;
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
