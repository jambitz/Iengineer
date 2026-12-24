import { parentPort } from "node:worker_threads";
import { setTimeout as delay } from "node:timers/promises";
import type { SessionInfo, SourceStatus } from "@iengineer/contracts";
import { buildFrame, type IrsdkTelemetry } from "./build-frame";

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
  | { type: "status"; status: SourceStatus }
  | { type: "session"; session: SessionInfo }
  | { type: "frame"; frame: ReturnType<typeof buildFrame> }
  | { type: "error"; reason: string }
  | { type: "stopped" };

function post(message: WorkerMessage): void {
  port.postMessage(message);
}

interface IrsdkLike {
  startSDK(): boolean;
  stopSDK(): void;
  waitForData(timeoutMs?: number): boolean;
  getTelemetry(): IrsdkTelemetry;
  getSessionData(): unknown;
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

  sdk.startSDK();

  let connected = false;
  while (running) {
    if (!sdk.waitForData(1000)) {
      if (connected) {
        connected = false;
        post({
          type: "status",
          status: { state: "disconnected", reason: "sim not running or disconnected" },
        });
      }
      // `waitForData` may return immediately with no data (e.g. the mock SDK on
      // non-Windows). Yield so we neither spin a core nor block async SDK work.
      await delay(100);
      continue;
    }

    if (!connected) {
      connected = true;
      post({ type: "status", status: { state: "live" } });
      post({ type: "session", session: { raw: JSON.stringify(sdk.getSessionData()) } });
    }

    const telemetry = sdk.getTelemetry();
    const sessionTime = telemetry.SessionTime?.value?.[0];
    const sessionTimeSeconds =
      typeof sessionTime === "number" && Number.isFinite(sessionTime) ? sessionTime : 0;
    post({ type: "frame", frame: buildFrame(telemetry, sessionTimeSeconds) });
  }

  sdk.stopSDK();
  post({ type: "stopped" });
}

void main();
