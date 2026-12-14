// [LAW:single-enforcer] Terminal width has exactly one authoritative source:
// the live client's shell context (env / ioctl), captured at the wire boundary
// and threaded through as request data.
//
// [LAW:dataflow-not-control-flow] Statusline gutter reserve is data on each
// registered agent definition (`src/agents/registry.ts`), never a hardcoded
// agent switch here.

import { DEFAULT_AGENT, agentById } from "../agents/registry.js";

const DEFAULT_RESERVE = DEFAULT_AGENT.statuslineReserve;

export function statuslineReserve(agent: string | undefined): number {
  return agentById(agent)?.statuslineReserve ?? DEFAULT_RESERVE;
}

// [LAW:single-enforcer] The canonical raw-cols → usable-cols transform.
// Every consumer that needs to honor the host agent's statusline gutter routes
// through here; there is no parallel `cols - N` math anywhere.
export function applyClaudeCodeReserve(rawCols: number): number {
  return Math.max(1, rawCols - DEFAULT_RESERVE);
}

export function applyStatuslineReserve(
  rawCols: number,
  agent?: string,
): number {
  return Math.max(1, rawCols - statuslineReserve(agent));
}

// The raw columns a client reports for a bar drawn `usableCols` wide: the
// reserve's inverse, for a client that names the width it wants drawn.
export function columnsReserving(usableCols: number): number {
  return usableCols + DEFAULT_RESERVE;
}
