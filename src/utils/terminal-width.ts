// [LAW:single-enforcer] Terminal width has exactly one authoritative source:
// the live client's shell context (env / ioctl), captured at the wire boundary
// and threaded through as request data. This module applies the agent's own
// statusline gutter to a width the caller already holds.

// [LAW:single-enforcer] The canonical raw-cols → usable-cols transform. Every
// consumer that honors an agent's statusline gutter routes through here;
// there is no parallel `cols - N` math anywhere.
export function applyStatuslineReserve(
  rawCols: number,
  agent: { readonly statuslineReserve: number },
): number {
  return Math.max(1, rawCols - agent.statuslineReserve);
}
