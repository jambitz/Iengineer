import { parentPort } from "node:worker_threads";
import { runReadLoop, type IrsdkLike, type ReadLoopMessage } from "./live-read-loop";

/**
 * The only file that imports irsdk-node. Kept behind a worker thread so the main
 * thread never blocks on the synchronous SDK reads. irsdk-node is Windows-only,
 * so the import is guarded and failures are reported as `unknown`, not guessed.
 *
 * API names below are taken from irsdk-node@4.4.0:
 * - `dist/types/irsdk-node.d.ts`: class `IRacingSDK`, `startSDK()`, `stopSDK()`,
 *   `waitForData(timeout?)`, `getTelemetry()`, `getSessionData()`.
 * - `README.md`: the documented construct -> `startSDK()` -> `waitForData()` loop.
 */

if (!parentPort) {
  throw new Error("live-worker must be started as a worker thread");
}
const port = parentPort;

type WorkerMessage =
  | ReadLoopMessage
  | { type: "error"; reason: string }
  | { type: "stopped" };

function post(message: WorkerMessage): void {
  port.postMessage(message);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let running = true;
port.on("message", (message: { type?: string }) => {
  if (message?.type === "stop") {
    running = false;
  }
});

async function main(): Promise<void> {
  post({ type: "status", status: { state: "connecting" } });

  let sdk: IrsdkLike;
  try {
    // Non-literal specifier: the module is optional and only present on Windows.
    const specifier = "irsdk-node";
    const module = (await import(specifier)) as {
      IRacingSDK: new (config?: { autoEnableTelemetry?: boolean }) => IrsdkLike;
    };
    if (typeof module.IRacingSDK !== "function") {
      throw new Error("irsdk-node did not export IRacingSDK");
    }
    sdk = new module.IRacingSDK({ autoEnableTelemetry: true });
  } catch (error) {
    post({ type: "error", reason: `irsdk-node unavailable: ${describe(error)}` });
    return;
  }

  // The loop yields between iterations so it observes `running = false` and
  // stops the SDK itself. The worker is never terminated, which would interrupt
  // a native SDK call.
  await runReadLoop(sdk, { post, isRunning: () => running });

  post({ type: "stopped" });
  // Close the port so the worker can exit on its own once the loop has stopped.
  port.close();
}

void main();
