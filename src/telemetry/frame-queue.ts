/**
 * Bounded FIFO queue. When full it drops the oldest *droppable* item instead of
 * blocking, so the recording hot path never stalls. Every drop is reported to
 * the caller for counting and logging.
 */
export class BoundedQueue<T> {
  private readonly items: T[] = [];
  private droppedCount = 0;

  constructor(
    private readonly capacity: number,
    private readonly isDroppable: (item: T) => boolean,
    private readonly onDrop: (item: T) => void,
  ) {
    if (capacity < 1) {
      throw new RangeError("capacity must be >= 1");
    }
  }

  get size(): number {
    return this.items.length;
  }

  get dropped(): number {
    return this.droppedCount;
  }

  push(item: T): void {
    if (this.items.length < this.capacity) {
      this.items.push(item);
      return;
    }

    const droppableIndex = this.items.findIndex((candidate) => this.isDroppable(candidate));
    if (droppableIndex >= 0) {
      const [victim] = this.items.splice(droppableIndex, 1);
      if (victim !== undefined) {
        this.#drop(victim);
      }
      this.items.push(item);
      return;
    }

    // Nothing droppable in the queue (e.g. all session records): drop the newest.
    this.#drop(item);
  }

  shift(): T | undefined {
    return this.items.shift();
  }

  #drop(item: T): void {
    this.droppedCount += 1;
    this.onDrop(item);
  }
}
