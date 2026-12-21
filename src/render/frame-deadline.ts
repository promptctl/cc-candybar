// [LAW:single-enforcer] JSON writes all non-finite numbers as null. Only
// positive Infinity means that no row or template has scheduled a change.
export function frameDeadline(...times: number[]): number {
  const next = Math.min(...times);
  if (next !== Infinity && !Number.isFinite(next))
    throw new RangeError(`Invalid frame deadline: ${next}`);
  return next;
}
