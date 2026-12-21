// [LAW:no-ambient-temporal-coupling] Use the same fixed boundaries for a
// dated cause and a paint. Only a rest discards the fractional interval.
export const stepSeconds = 1 / 240;
const stepMs = 1000 * stepSeconds;
const stallMs = 100;

export class Timeline {
  private lastMs?: number;
  private fraction = 0;
  suspendedSeconds = 0;

  get awake() {
    return this.lastMs !== undefined;
  }

  wake(nowMs: number) {
    this.lastMs ??= nowMs;
  }

  // [LAW:no-ambient-temporal-coupling] Preserve the unfinished fraction
  // when the layout disappears, even through dated inputs during the gap.
  suspendThrough(nowMs: number) {
    if (this.lastMs === undefined) return;
    const gap = Math.max(0, nowMs - this.lastMs);
    this.suspendedSeconds += gap / 1000;
    this.lastMs += gap;
  }

  advance(nowMs: number, step: () => boolean) {
    if (this.lastMs === undefined) return;
    const delta = Math.max(0, nowMs - this.lastMs);
    const elapsed = Math.min(stallMs, delta);
    this.lastMs += delta;
    this.suspendedSeconds += (delta - elapsed) / 1000;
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
