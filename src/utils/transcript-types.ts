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
  // Epoch milliseconds: a number, which no fold sharing the entry can change
  // as it could a Date.
  readonly timestampMs: number;
  // [LAW:one-source-of-truth] The pruned projection carries every scalar any
  // consumer reads, and nothing else: holding a line's parsed JSON (its
  // content arrays hold whole responses) costs hundreds of MB of heap churn
  // per re-parse. `kind` is the one classification the folds read.
  readonly kind: MessageKind;
  readonly message: {
    readonly id?: string;
    readonly usage?: UsageCounts;
    readonly model?: string;
    // Why a response stopped: `tool_use` while its turn goes on.
    readonly stopReason?: string;
  };
  readonly costUSD?: number;
  readonly isSidechain?: boolean;
  // [LAW:one-source-of-truth] What this entry says the agent is DOING,
  // projected by its dialect's parse rather than by a second scanner
  // (src/utils/transcript-activity.ts). Same discipline as `kind`: bounded
  // scalars, never a content array. Undefined for every entry that
  // contributes no activity, which is most of them.
  readonly activity?: EntryActivity;
  // The API request a response answered; with the message's id, it names the
  // response whose blocks Claude Code writes as a run of entries.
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
  // The provider's prompt cache as its lines show it, or null where the
  // provider states no lifetime for it, so no expiry is ever drawn from
  // another provider's.
  readonly cache: PromptCache | null;
}

export interface PromptCache {
  // Matches a raw line reporting a positive prompt-cache read or creation.
  readonly hit: RegExp;
  // How long the provider keeps a cached prompt after its last use. A
  // property of the upstream cache, not a knob of this renderer.
  readonly ttlMs: number;
}

// A transcript file and the dialect its lines are written in.
export interface TranscriptRef {
  readonly path: string;
  readonly format: TranscriptFormat;
}
