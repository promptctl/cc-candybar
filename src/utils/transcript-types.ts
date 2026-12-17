// [LAW:one-source-of-truth] The shared transcript entry shape and pluggable
// TranscriptFormat contract consumed by transcript-line.ts and all transcript
// folds. Pure and dependency-minimal so the transcript parse worker loads only
// this graph.

import type { EntryActivity, MessageKind } from "./transcript-activity";

export interface UsageCounts {
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly cache_creation_input_tokens: number;
  readonly cache_read_input_tokens: number;
}

// Every count zero: what a usage that writes some counts starts from, and what
// a message that states no usage used.
export const NO_TOKENS: { readonly [Count in keyof UsageCounts]: 0 } = {
  input_tokens: 0,
  output_tokens: 0,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
};

// [LAW:types-are-the-program] The tokens a message used, and whether the
// message states them. Every count is a number in either case, so a sum, a
// price or a comparison reads them without asking; a message that states no
// usage used none, and can hold no other count. `stated` is for the one
// question the counts cannot answer: a session's totals count a response only
// for the usage it states, so a session of none has no totals, where a
// response stating zero gives it totals of zero.
export type Usage =
  | ({ readonly stated: true } & UsageCounts)
  | ({ readonly stated: false } & typeof NO_TOKENS);

export const NO_USAGE = { stated: false, ...NO_TOKENS } satisfies Usage;

// [LAW:one-source-of-truth] What a message that is no response says of usage
// and model: it states no usage and names no model. Claude Code's parse
// builds no entry from it, because it reads both off every record, and a user
// record that states a usage is counted.
export const NOT_A_RESPONSE = {
  usage: NO_USAGE,
  model: null,
} satisfies ParsedEntry["message"];

// [LAW:single-enforcer] The one reading of a message's token counts, for
// every dialect: `count` reads a count by its name in the dialect's own
// spelling. A usage that writes none of the counts states none; one that
// writes any is every count, an unwritten one being zero; and one whose count
// is not a number is malformed.
export const MALFORMED_USAGE = Symbol("malformed usage");
const USAGE_KEYS = [
  "input_tokens",
  "output_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
] as const;

export function tokenCountsOf(
  count: (key: keyof UsageCounts) => unknown,
): Usage | typeof MALFORMED_USAGE {
  const counts: Record<keyof UsageCounts, number> = { ...NO_TOKENS };
  let written = false;
  for (const key of USAGE_KEYS) {
    const value = count(key);
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isFinite(value))
      return MALFORMED_USAGE;
    counts[key] = value;
    written = true;
  }
  return written ? { stated: true, ...counts } : NO_USAGE;
}

// [LAW:single-enforcer] The one reading of the model a message names, for
// every dialect: the name, or null for a message that names none. An empty
// name is none, as a field left out is, so no price table is asked for the
// rates of an empty name and no log names one.
export function modelOf(model: unknown): string | null {
  return typeof model === "string" && model !== "" ? model : null;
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
    readonly usage: Usage;
    // The model the message names, null for one that names none (modelOf).
    readonly model: string | null;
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
