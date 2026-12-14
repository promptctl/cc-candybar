// [LAW:one-source-of-truth] The shared transcript entry shape and pluggable
// TranscriptFormat contract consumed by transcript-line.ts and all transcript
// folds. Pure and dependency-minimal so the transcript parse worker loads only
// this graph.

import type { EntryActivity, MessageKind } from "./transcript-activity";

export interface UsageCounts {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_creation_input_tokens?: number;
  readonly cache_read_input_tokens?: number;
}

// [LAW:types-are-the-program] Readonly throughout: one window's parse is
// shared by every fold that reads it, so an entry is never a fold's to change.
export interface ParsedEntry {
  readonly timestampMs: number;
  readonly kind: MessageKind;
  readonly message: {
    readonly id?: string;
    readonly usage?: UsageCounts;
    readonly model?: string;
    readonly stopReason?: string;
  };
  readonly costUSD?: number;
  readonly isSidechain?: boolean;
  readonly activity?: EntryActivity;
  readonly requestId?: string;
}

// [LAW:types-are-the-program] What reading one line produced: a parsed message
// entry, nothing to read (blank or non-message record), or a line dropped with
// the reason why.
export type LineRead =
  | { readonly kind: "entry"; readonly entry: ParsedEntry }
  | { readonly kind: "none" }
  | { readonly kind: "dropped"; readonly reason: string };

export const NO_ENTRY: LineRead = { kind: "none" };
export const dropped = (reason: string): LineRead => ({
  kind: "dropped",
  reason,
});

// [LAW:locality-or-seam] Pluggable transcript line format. Adding a coding
// agent with its own JSONL log shape adds one TranscriptFormat entry without
// modifying transcript-line.ts or cache.ts.
export interface TranscriptFormat {
  readonly id: string;
  // Matches a decoded JSON object belonging to this agent's transcript schema.
  matches(parsed: Record<string, unknown>): boolean;
  // Translates one matched record into the canonical ParsedEntry contract.
  parse(parsed: Record<string, unknown>): LineRead;
  // Regex source fragment matching a positive prompt-cache read/creation field
  // in raw JSONL lines (combined once into CACHE_HIT_RE).
  readonly cacheHitPattern: string;
}
