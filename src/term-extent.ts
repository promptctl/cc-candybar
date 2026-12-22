// The client's terminal-extent probe, one function for both axes.
//
// [LAW:one-type-per-behavior] Columns and rows are the same fact about two
// axes: the shell's env var (COLUMNS / LINES — Bash exports them on resize and
// Claude Code propagates them to hook commands) first, then the terminal's
// own geometry as the client reads it (src/client-terminal.ts: stderr when it
// is a terminal, else the controlling terminal; mirrors the Rust client's
// detect_term_extents).
// `undefined` is the honest "could not determine", never a guessed size —
// the daemon falls back to its own pure lookup chain.

import { positiveU32 } from "./utils/positive-u32";

// [LAW:one-source-of-truth] The env value is read as the Rust client reads it
// (positiveU32).
export function detectTermExtent(
  envValue: string | undefined,
  ttyExtent: number | undefined,
): number | undefined {
  const fromEnv = positiveU32(envValue);
  if (fromEnv !== undefined) return fromEnv;
  if (ttyExtent && ttyExtent > 0) return ttyExtent;
  return undefined;
}
