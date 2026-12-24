import { describe, expect, it } from "vitest";
import { runReadLoop, type IrsdkLike, type ReadLoopMessage } from "../src/live-read-loop";

/** A fake SDK that records the calls the read loop makes. */
class FakeSdk implements IrsdkLike {
  startCalls = 0;
  stopCalls = 0;
  waitCalls = 0;
  telemetryCalls = 0;

  constructor(private readonly dataAvailable: () => boolean) {}

  startSDK(): boolean {
    this.startCalls += 1;
    return true;
  }

  stopSDK(): void {
    this.stopCalls += 1;
  }

  waitForData(): boolean {
    this.waitCalls += 1;
    return this.dataAvailable();
  }

  getTelemetry(): ReturnType<IrsdkLike["getTelemetry"]> {
    this.telemetryCalls += 1;
    return { SessionTime: { value: [this.telemetryCalls] } };
  }

  getSessionData(): unknown {
    return { TrackName: "test" };
  }
}

describe("runReadLoop - cooperative shutdown", () => {
  it("yields every iteration, then stops the SDK when signalled", async () => {
    const messages: ReadLoopMessage[] = [];
    let running = true;
    let yields = 0;
    const sdk = new FakeSdk(() => true);

    await runReadLoop(sdk, {
      post: (message) => messages.push(message),
      isRunning: () => running,
      // Stand in for a "stop" message arriving on a later turn of the event loop:
      // the loop can only observe it if it yields between iterations.
      yieldToEventLoop: async () => {
        yields += 1;
        if (yields >= 3) {
          running = false;
        }
      },
      delay: async () => undefined,
    });

    expect(sdk.startCalls).toBe(1);
    expect(sdk.stopCalls).toBe(1);
    expect(yields).toBe(3);
    // No SDK read happens once the stop has been observed.
    expect(sdk.waitCalls).toBe(3);
    expect(sdk.telemetryCalls).toBe(3);
    expect(messages.filter((message) => message.type === "frame")).toHaveLength(3);
  });

  it("stops the SDK even when the stop arrives before any data", async () => {
    const sdk = new FakeSdk(() => false);
    let running = true;

    await runReadLoop(sdk, {
      post: () => undefined,
      isRunning: () => running,
      yieldToEventLoop: async () => {
        running = false;
      },
      delay: async () => undefined,
      idleDelayMs: 0,
      waitTimeoutMs: 0,
    });

    expect(sdk.startCalls).toBe(1);
    expect(sdk.stopCalls).toBe(1);
    expect(sdk.waitCalls).toBe(1);
    expect(sdk.telemetryCalls).toBe(0);
  });
});
