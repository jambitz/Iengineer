import { describe, expect, it } from "vitest";
import { PriorityCallQueue, type Call } from "../priority-queue";

function call(
  id: string,
  priority: Call["priority"],
  createdAt: number,
  isStillValid: Call["isStillValid"] = () => true,
): Call {
  return { id, priority, phraseIds: [id], createdAt, isStillValid };
}

describe("PriorityCallQueue", () => {
  it("takes lower priority numbers first and preserves FIFO order for ties", () => {
    const queue = new PriorityCallQueue();
    queue.enqueue(call("gap-a", 4, 0));
    queue.enqueue(call("flag", 2, 1));
    queue.enqueue(call("side", 1, 2));
    queue.enqueue(call("repair", 2, 3));

    expect(queue.takeNext({}, 4)?.id).toBe("side");
    expect(queue.takeNext({}, 4)?.id).toBe("flag");
    expect(queue.takeNext({}, 4)?.id).toBe("repair");
    expect(queue.takeNext({}, 4)?.id).toBe("gap-a");
  });

  it("drops invalid calls and expires priority 4 after five seconds", () => {
    const queue = new PriorityCallQueue();
    queue.enqueue(call("stale-state", 2, 0, () => false));
    queue.enqueue(call("expired-radio", 4, 0));
    queue.enqueue(call("valid", 3, 0));

    expect(queue.takeNext({}, 5001)?.id).toBe("valid");
    expect(queue.takeNext({}, 5001)).toBeUndefined();
  });

  it("bounds storage and evicts the oldest lowest-priority call for a higher one", () => {
    const queue = new PriorityCallQueue({ capacity: 2 });
    queue.enqueue(call("gap", 4, 0));
    queue.enqueue(call("fuel", 3, 1));

    expect(queue.enqueue(call("side", 1, 2))).toBe(true);
    expect(queue.size).toBe(2);
    expect(queue.takeNext({}, 3)?.id).toBe("side");
    expect(queue.takeNext({}, 3)?.id).toBe("fuel");
    expect(queue.takeNext({}, 3)).toBeUndefined();
  });

  it("keeps the newest priority-one call when a bounded queue is full", () => {
    const queue = new PriorityCallQueue({ capacity: 1 });
    queue.enqueue(call("old-side", 1, 0));

    expect(queue.enqueue(call("new-side", 1, 1))).toBe(true);
    expect(queue.takeNext({}, 2)?.id).toBe("new-side");
  });
});
