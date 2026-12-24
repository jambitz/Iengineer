import { describe, expect, it, vi } from "vitest";
import { BoundedQueue } from "../src/frame-queue";

interface Item {
  id: number;
  droppable: boolean;
}

describe("BoundedQueue", () => {
  it("keeps items below capacity in FIFO order", () => {
    const queue = new BoundedQueue<Item>(3, (i) => i.droppable, () => {});
    queue.push({ id: 1, droppable: true });
    queue.push({ id: 2, droppable: true });

    expect(queue.size).toBe(2);
    expect(queue.dropped).toBe(0);
    expect(queue.shift()?.id).toBe(1);
    expect(queue.shift()?.id).toBe(2);
  });

  it("drops the oldest droppable item when full and counts it", () => {
    const onDrop = vi.fn();
    const queue = new BoundedQueue<Item>(2, (i) => i.droppable, onDrop);
    queue.push({ id: 1, droppable: true });
    queue.push({ id: 2, droppable: true });
    queue.push({ id: 3, droppable: true });

    expect(queue.size).toBe(2);
    expect(queue.dropped).toBe(1);
    expect(onDrop).toHaveBeenCalledWith({ id: 1, droppable: true });
    expect(queue.shift()?.id).toBe(2);
    expect(queue.shift()?.id).toBe(3);
  });

  it("never drops a non-droppable item while a droppable one exists", () => {
    const onDrop = vi.fn();
    const queue = new BoundedQueue<Item>(2, (i) => i.droppable, onDrop);
    queue.push({ id: 1, droppable: false });
    queue.push({ id: 2, droppable: true });
    queue.push({ id: 3, droppable: true });

    expect(onDrop).toHaveBeenCalledWith({ id: 2, droppable: true });
    expect(queue.shift()?.id).toBe(1);
    expect(queue.shift()?.id).toBe(3);
  });

  it("rejects a non-positive capacity", () => {
    expect(() => new BoundedQueue<Item>(0, () => true, () => {})).toThrow(RangeError);
  });
});
