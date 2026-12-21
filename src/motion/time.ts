// [LAW:no-ambient-temporal-coupling] Use the same fixed boundaries for a
// dated cause and a paint. Only a rest discards the fractional interval.
export const stepSeconds = 1 / 240;
const stepMs = 1000 * stepSeconds;
const stallMs = 100;

export class Timeline {
  private lastMs?: number;
  private fraction = 0;

  get awake() {
    return this.lastMs !== undefined;
  }

  wake(nowMs: number) {
    this.lastMs ??= nowMs;
  }

  advance(nowMs: number, step: () => boolean) {
    if (!this.awake) return;
    const elapsed = Math.min(stallMs, Math.max(0, nowMs - this.lastMs!));
    this.lastMs = nowMs;
    this.fraction += elapsed / stepMs;
    // Round only the roundoff at a boundary, never a partial paint.
    while (this.fraction >= 1 - 1e-9) {
      this.fraction -= 1;
      if (!step()) {
        this.lastMs = undefined;
        this.fraction = 0;
        return;
      }
    }
  }
}
