import { describe, expect, it, vi } from "vitest";
import type { Call } from "../priority-queue";
import { SharedRadioArbiter } from "../shared-radio-arbiter";

function makeCall(id: string, priority: 1 | 2 | 3 | 4): Call<null> {
  return {
    id,
    priority,
    phraseIds: [id],
    createdAt: 0,
    isStillValid: () => true,
  };
}

describe("SharedRadioArbiter", () => {
  it("immediately interrupts an active engineer response for priority 1 and 2 spotter calls", async () => {
    for (const priority of [1, 2] as const) {
      const order: string[] = [];
      let resolveEngineer!: () => void;
      const engineerDone = new Promise<void>((resolve) => {
        resolveEngineer = resolve;
      });
      const onInterruptEngineer = vi.fn(() => {
        order.push("interrupt-engineer");
        resolveEngineer();
      });
      const playSpotter = vi.fn(async (call: Call<null>) => {
        order.push(`spotter:${call.id}`);
      });

      const arbiter = new SharedRadioArbiter<null>({
        interruptThreshold: 2,
        playSpotter,
      });

      const engineerPromise = arbiter.runEngineerTurn(async () => {
        order.push("engineer-start");
        await engineerDone;
        order.push("engineer-end");
      }, onInterruptEngineer);

      await Promise.resolve();
      const spotterCall = makeCall(`p${priority}`, priority);
      arbiter.notifySpotterCall(spotterCall);
      await engineerPromise;
      await arbiter.runWhenIdle(() => playSpotter(spotterCall));

      expect(onInterruptEngineer).toHaveBeenCalledTimes(1);
      expect(order.indexOf("interrupt-engineer")).toBeLessThan(
        order.indexOf(`spotter:p${priority}`),
      );
    }
  });

  it("defers priority 3 and 4 spotter calls until the active engineer response finishes", async () => {
    const order: string[] = [];
    let releaseEngineer!: () => void;
    const engineerGate = new Promise<void>((resolve) => {
      releaseEngineer = resolve;
    });
    const onInterruptEngineer = vi.fn();
    const arbiter = new SharedRadioArbiter<null>({
      interruptThreshold: 2,
      playSpotter: async (call) => {
        order.push(`spotter:${call.id}`);
      },
    });

    const engineerPromise = arbiter.runEngineerTurn(async () => {
      order.push("engineer-start");
      await engineerGate;
      order.push("engineer-end");
    }, onInterruptEngineer);

    await Promise.resolve();
    const p4Call = makeCall("fuel-update", 4);
    arbiter.notifySpotterCall(p4Call);
    expect(onInterruptEngineer).not.toHaveBeenCalled();

    const deferredSpotter = arbiter.runWhenIdle(async () => {
      order.push("spotter:fuel-update");
    });
    await Promise.resolve();
    expect(order).toEqual(["engineer-start"]);

    releaseEngineer();
    await Promise.all([engineerPromise, deferredSpotter]);
    expect(order).toEqual(["engineer-start", "engineer-end", "spotter:fuel-update"]);
  });
});
