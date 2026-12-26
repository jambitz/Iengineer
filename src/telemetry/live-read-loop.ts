import { setImmediate as yieldNow, setTimeout as delay } from "node:timers/promises";
import type { SessionInfo, SourceStatus } from "../contracts";
import { buildFrame, type IrsdkTelemetry } from "./build-frame";
import { buildSession } from "./build-session";

/** The subset of irsdk-node's `IRacingSDK` the read loop uses (verified against 4.4.0). */
export interface IrsdkLike {
  startSDK(): boolean;
  stopSDK(): void;
  waitForData(timeoutMs?: number): boolean;
  getTelemetry(): IrsdkTelemetry;
  getSessionData(): unknown;
}

export type ReadLoopMessage =
  | { type: "status"; status: SourceStatus }
  | { type: "session"; session: SessionInfo }
  | { type: "frame"; frame: ReturnType<typeof buildFrame> };

export interface ReadLoopOptions {
  post: (message: ReadLoopMessage) => void;
  /** Polled between iterations; the loop stops once it returns false. */
  isRunning: () => boolean;
  /** Passed to the SDK's blocking `waitForData`. Default 1000ms. */
  waitTimeoutMs?: number;
  /** Pause when there is no data (e.g. the mock SDK). Default 100ms. */
  idleDelayMs?: number;
  /** Injectable seams for tests. */
  delay?: (ms: number) => Promise<void>;
  yieldToEventLoop?: () => Promise<void>;
}

/**
 * The SDK read loop. Runs until `isRunning()` returns false, then stops the SDK.
 *
 * It yields to the event loop after every iteration. Without that yield a queued
 * stop message can never be observed, and the only way to end the loop would be
 * to terminate the worker — which interrupts the loop inside a synchronous,
 * native SDK call (`getTelemetry`/`waitForData`) and crashes the process with
 * `Error::ThrowAsJavaScriptException napi_throw`.
 */
export async function runReadLoop(sdk: IrsdkLike, options: ReadLoopOptions): Promise<void> {
  const { post, isRunning } = options;
  const waitTimeoutMs = options.waitTimeoutMs ?? 1000;
  const idleDelayMs = options.idleDelayMs ?? 100;
  const delayFn = options.delay ?? delay;
  const yieldFn = options.yieldToEventLoop ?? yieldNow;

  sdk.startSDK();

  let connected = false;
  while (isRunning()) {
    if (!sdk.waitForData(waitTimeoutMs)) {
      if (connected) {
        connected = false;
        post({
          type: "status",
          status: { state: "disconnected", reason: "sim not running or disconnected" },
        });
      }
      // `waitForData` may return immediately with no data (e.g. the mock SDK on
      // non-Windows); pause so we neither spin a core nor starve async SDK work.
      await delayFn(idleDelayMs);
      await yieldFn();
      continue;
    }

    if (!connected) {
      connected = true;
      post({ type: "status", status: { state: "live" } });
      post({ type: "session", session: buildSession(sdk.getSessionData()) });
    }

    const telemetry = sdk.getTelemetry();
    const sessionTime = telemetry.SessionTime?.value?.[0];
    const sessionTimeSeconds =
      typeof sessionTime === "number" && Number.isFinite(sessionTime) ? sessionTime : 0;
    post({ type: "frame", frame: buildFrame(telemetry, sessionTimeSeconds) });

    // Yield between iterations so a queued stop message is processed before the
    // next synchronous SDK call.
    await yieldFn();
  }

  sdk.stopSDK();
}
