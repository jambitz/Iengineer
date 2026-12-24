import { parseArgs } from "node:util";
import { LiveSource } from "../live-source";
import { Recorder } from "../recorder";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: "string", short: "o" },
      duration: { type: "string", short: "d" },
    },
  });

  if (values.out === undefined) {
    console.error("usage: pnpm record --out <file> [--duration <seconds>]");
    process.exitCode = 1;
    return;
  }

  let stopAfterSeconds: number | undefined;
  if (values.duration !== undefined) {
    const seconds = Number(values.duration);
    if (!Number.isFinite(seconds) || seconds <= 0) {
      console.error(`invalid --duration "${values.duration}", expected a positive number of seconds`);
      process.exitCode = 1;
      return;
    }
    stopAfterSeconds = seconds;
  }

  const source = new LiveSource();
  const recorder = new Recorder(source, { path: values.out });
  const stdin = process.stdin;

  let shuttingDown = false;
  let startedAtMs = Date.now();
  let durationTimer: ReturnType<typeof setTimeout> | undefined;

  function cleanup(): void {
    if (durationTimer !== undefined) {
      clearTimeout(durationTimer);
      durationTimer = undefined;
    }
    stdin.removeListener("data", onStdinData);
    if (stdin.isTTY) {
      stdin.setRawMode(false);
    }
    stdin.pause();
  }

  // The recording is only complete once `recorder.stop()` resolves: it stops the
  // source, drains the queue, closes the gzip stream and waits for the trailer to
  // reach disk. Signals are not delivered reliably through pnpm/tsx on Windows
  // (Git Bash), so pressing "q" and `--duration` are the dependable stop paths.
  async function shutdown(reason: string): Promise<void> {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    cleanup();
    try {
      await recorder.stop();
    } catch (error) {
      console.error(`[record] failed to stop cleanly: ${messageOf(error)}`);
      process.exitCode = 1;
      return;
    }
    const stats = recorder.getStats();
    const elapsedSeconds = (Date.now() - startedAtMs) / 1000;
    console.error(
      `[record] stopped (${reason}): ${stats.framesWritten} frames written, ` +
        `${stats.framesDropped} dropped (${(stats.dropRatio * 100).toFixed(2)}%), ` +
        `${elapsedSeconds.toFixed(1)}s -> ${values.out}`,
    );
  }

  function onStdinData(chunk: Buffer): void {
    // In raw mode Ctrl+C arrives as an ETX byte (\x03) rather than SIGINT.
    const text = chunk.toString("utf8").toLowerCase();
    if (text.includes("q")) {
      void shutdown("quit");
    } else if (text.includes("\u0003")) {
      void shutdown("Ctrl+C");
    }
  }

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await recorder.start();
  } catch (error) {
    // Shut the recorder down so the worker and file handles do not keep the
    // process alive after a fatal start failure (e.g. irsdk-node missing).
    await recorder.stop();
    console.error(messageOf(error));
    process.exitCode = 1;
    return;
  }

  startedAtMs = Date.now();

  if (stdin.isTTY) {
    stdin.setRawMode(true);
  }
  stdin.resume();
  stdin.on("data", onStdinData);

  if (stopAfterSeconds !== undefined) {
    durationTimer = setTimeout(() => {
      void shutdown(`duration ${stopAfterSeconds}s`);
    }, stopAfterSeconds * 1000);
  }

  const stops = ['press "q"', "Ctrl+C"];
  if (stopAfterSeconds !== undefined) {
    stops.push(`auto-stop after ${stopAfterSeconds}s`);
  }
  console.error(`[record] recording to ${values.out}, stop with ${stops.join(", ")}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
