// The rank comes from dependency order, independent of which inputs change.
// Retain a single pending evaluation at a join even when both arms change.
export function work<T extends object>(
  ready: ReadonlySet<T>,
  rank: ReadonlyMap<T, number>,
  additional?: ReadonlySet<T>,
) {
  const scheduled = new Set(ready);
  if (additional) for (const step of additional) scheduled.add(step);
  function position(item: T) {
    const index = rank.get(item);
    if (index === undefined) throw Error("unplanned calculation");
    return index;
  }
  const remaining = Array.from(scheduled).sort(
    (a, b) => position(b) - position(a),
  );
  return {
    scheduled,
    next: () => remaining.pop(),
    add(item: T) {
      if (scheduled.has(item)) return;
      scheduled.add(item);
      const at = position(item);
      let lo = 0,
        hi = remaining.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        const other = remaining[mid];
        if (other && position(other) > at) lo = mid + 1;
        else hi = mid;
      }
      remaining.splice(lo, 0, item);
    },
  };
}
