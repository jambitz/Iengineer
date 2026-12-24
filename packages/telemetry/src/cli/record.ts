import { parseArgs } from "node:util";
import { LiveSource } from "../live-source";
import { Recorder } from "../recorder";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { out: { type: "string", short: "o" } },
  });

  if (values.out === undefined) {
    console.error("usage: pnpm record --out <file>");
    process.exitCode = 1;
    return;
  }

  const source = new LiveSource();
  const recorder = new Recorder(source, { path: values.out });

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    await recorder.stop();
    const stats = recorder.getStats();
    console.error(
      `[record] wrote ${stats.framesWritten} frames, dropped ${stats.framesDropped} ` +
        `(${(stats.dropRatio * 100).toFixed(2)}%)`,
    );
  };

  process.on("SIGINT", () => {
    void shutdown().then(() => process.exit(0));
  });

  try {
    await recorder.start();
  } catch (error) {
    // Shut the recorder down so the worker and file handles do not keep the
    // process alive after a fatal start failure (e.g. irsdk-node missing).
    await recorder.stop();
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
    return;
  }

  console.error(`[record] recording to ${values.out}, press Ctrl+C to stop`);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
