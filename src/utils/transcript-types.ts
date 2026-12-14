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

// [LAW:locality-or-seam] One JSONL transcript dialect: a coding agent's
// definition names the one its transcripts are written in, so a line is read
// in its session's dialect, never guessed from its shape.
export interface TranscriptFormat {
  // Names the dialect where a window crosses to the parse worker.
  readonly id: string;
  // Translates one record into the canonical ParsedEntry contract.
  parse(parsed: Record<string, unknown>): LineRead;
  // Matches a raw line reporting a positive prompt-cache read or creation.
  readonly cacheHit: RegExp;
}

// A transcript file and the dialect its lines are written in.
export interface TranscriptRef {
  readonly path: string;
  readonly format: TranscriptFormat;
}
