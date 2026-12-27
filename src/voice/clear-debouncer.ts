export type SidePresence = "side" | "clear" | "unknown";

const CLEAR_STABLE_MS = 250;

export class ClearCallDebouncer {
  private sideCallActive = false;
  private clearSinceMs: number | undefined;

  update(presence: SidePresence, nowMs: number): boolean {
    if (presence === "side") {
      this.sideCallActive = true;
      this.clearSinceMs = undefined;
      return false;
    }
    if (presence === "unknown") {
      this.clearSinceMs = undefined;
      return false;
    }
    if (!this.sideCallActive) {
      return false;
    }
    if (this.clearSinceMs === undefined) {
      this.clearSinceMs = nowMs;
      return false;
    }
    if (nowMs - this.clearSinceMs < CLEAR_STABLE_MS) {
      return false;
    }
    this.sideCallActive = false;
    this.clearSinceMs = undefined;
    return true;
  }
}
