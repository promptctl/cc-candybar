// The one reading of a transcript line into what the folds read of it. Pure,
// and free of every filesystem import, because the parse worker loads exactly
// this graph: a worker that loaded the host's modules would pay for all of
// them.

import {
  entryActivity,
  turnText,
  type EntryActivity,
} from "./transcript-activity";

interface UsageCounts {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_creation_input_tokens?: number;
  readonly cache_read_input_tokens?: number;
}

// [LAW:types-are-the-program] The records that are the conversation's
// messages, the only records a fold reads.
type MessageType = "user" | "assistant";

// [LAW:types-are-the-program] Readonly throughout: one window's parse is
// shared by every fold that reads it, so an entry is never a fold's to change.
export interface ParsedEntry {
  readonly timestamp: Date;
  // [LAW:one-source-of-truth] The pruned projection carries every scalar any
  // consumer reads, and nothing else: holding a line's parsed JSON (its
  // content arrays hold whole responses) costs hundreds of MB of heap churn
  // per re-parse. `kind` is the one classification the folds read.
  readonly kind: MessageKind;
  readonly message: {
    readonly id?: string;
    readonly usage?: UsageCounts;
    readonly model?: string;
    // Why an assistant message stopped: `tool_use` while its turn goes on.
    readonly stopReason?: string;
  };
  readonly costUSD?: number;
  readonly isSidechain?: boolean;
  // [LAW:one-source-of-truth] What this entry says Claude is DOING, projected
  // here rather than by a second scanner (src/utils/transcript-activity.ts).
  // Same discipline as `kind`: bounded scalars out of `message.content[]`,
  // never the array. Undefined for every entry that contributes no activity,
  // which is most of them.
  readonly activity?: EntryActivity;
  // The API request a response answered; with the message's id, it names the
  // response whose blocks Claude Code writes as a run of entries.
  readonly requestId?: string;
}

// What a message is, read from the marks Claude Code writes. An assistant
// message is Claude's `response`. A user message is one of five:
// - `prompt`: input Claude answers, a person's or an SDK caller's — the input
//   Claude Code's own `turnPosition.promptIndex` counts.
// - `turn`: Claude Code opening another turn of the same prompt (an `origin`
//   other than human: a task notification, an auto-continuation).
// - `interrupt`: the marker Claude Code leaves when a person stops a turn.
// - `tool-result`: a tool's answer echoed back.
// - `claude-code`: what passes between the person and Claude Code without
//   reaching Claude as input — what Claude Code writes on its own (`isMeta`: a
//   skill's expanded body, a command caveat; a compaction summary; a command's
//   output) and what a person addresses to Claude Code itself (a built-in
//   command such as `/clear` or `/model`, a `!` shell command).
export type MessageKind =
  | "response"
  | "prompt"
  | "turn"
  | "interrupt"
  | "tool-result"
  | "claude-code";

// [LAW:one-source-of-truth] Classified once, at the parse site, from the
// record's type and the marks Claude Code writes — the message count, the
// response clock, the turn and the activity fold all read the one value.
function messageKindOf(
  type: MessageType,
  parsed: Record<string, unknown>,
  msg: Record<string, unknown>,
): MessageKind {
  if (type === "assistant") return "response";
  if (firstBlockType(msg) === "tool_result") return "tool-result";
  const origin =
    typeof parsed.origin === "object" && parsed.origin !== null
      ? (parsed.origin as { kind?: unknown }).kind
      : undefined;
  if (origin !== undefined && origin !== "human") return "turn";
  // Claude Code marks the rest only by the fixed text it writes. A skill
  // command, which Claude answers, leads with `<command-message>`; a built-in
  // command leads with `<command-name>`.
  const text = turnText(msg.content).trimStart();
  if (text.startsWith("[Request interrupted by user")) return "interrupt";
  return parsed.isMeta === true ||
    parsed.isCompactSummary === true ||
    CLAUDE_CODE_TEXT.test(text)
    ? "claude-code"
    : "prompt";
}

// The stop reasons that leave Claude working on its turn: a tool call, and the
// server pausing a long turn. A block of a response still streaming states
// none. Any other reason ends the turn, one the API adds later included, so
// an unknown stop ends a rate rather than holding it.
const TURN_GOES_ON: ReadonlySet<string | undefined> = new Set([
  undefined,
  "tool_use",
  "pause_turn",
]);

// [LAW:one-source-of-truth] Whether the session's turn is open after `entry`:
// input Claude answers opens one, an interrupt or a final response ends it,
// and everything else (a tool's answer, what Claude Code writes on its own, a
// subagent's sidechain) leaves it as it was.
export function turnOpenAfter(open: boolean, entry: ParsedEntry): boolean {
  if (entry.isSidechain) return open;
  switch (entry.kind) {
    case "prompt":
    case "turn":
      return true;
    case "interrupt":
      return false;
    case "tool-result":
    case "claude-code":
      return open;
    case "response":
      return TURN_GOES_ON.has(entry.message.stopReason);
  }
}

const CLAUDE_CODE_TEXT =
  /^<(?:command-name|local-command-std(?:out|err)|bash-(?:input|stdout|stderr))>/;

// The first content block's `type`; the array (full LLM text) is never
// retained. Text content (a bare string) has no block type.
function firstBlockType(msg: Record<string, unknown> | undefined): unknown {
  const content = msg?.content;
  return Array.isArray(content) && typeof content[0] === "object" && content[0]
    ? (content[0] as { type?: unknown }).type
    : undefined;
}

// [LAW:types-are-the-program] What one line gives a fold: its entry, for a
// user or assistant message; nothing, for a blank line or any other record
// (Claude Code's own: a title, a mode, an attachment, a copy of an API
// request, whose message repeats the conversation's), since a fold reads only
// the conversation; or a line the folds drop, and why (`reason` says what the
// line is: "is not JSON (…)").
export type LineRead =
  | { readonly kind: "entry"; readonly entry: ParsedEntry }
  | { readonly kind: "none" }
  | { readonly kind: "dropped"; readonly reason: string };

const NO_ENTRY: LineRead = { kind: "none" };
const dropped = (reason: string): LineRead => ({ kind: "dropped", reason });

// The token counts the folds read off a message's usage.
const USAGE_COUNTS = [
  "input_tokens",
  "output_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
] as const;

// [LAW:parse-dont-validate] A message's usage as the folds read it: none,
// when it writes no count (no usage, a null one, or one with none of the
// counts), since a fold counts a response only for the tokens it gives; its
// counts; or malformed, when a count it gives is not a number.
type Usage =
  | { readonly kind: "none" }
  | { readonly kind: "counts"; readonly counts: UsageCounts }
  | { readonly kind: "malformed" };

const NO_USAGE: Usage = { kind: "none" };

function usageOf(usage: unknown): Usage {
  if (usage === undefined || usage === null) return NO_USAGE;
  if (typeof usage !== "object" || Array.isArray(usage))
    return { kind: "malformed" };
  const given = usage as Record<string, unknown>;
  const counts: { -readonly [K in keyof UsageCounts]: UsageCounts[K] } = {};
  for (const key of USAGE_COUNTS) {
    const count = given[key];
    if (count === undefined || count === null) continue;
    if (typeof count !== "number" || !Number.isFinite(count))
      return { kind: "malformed" };
    counts[key] = count;
  }
  return Object.keys(counts).length === 0
    ? NO_USAGE
    : { kind: "counts", counts };
}

// [LAW:parse-dont-validate] The one parse of a line's object into the entry
// the folds read, keeping only the fields they use: the full object (whose
// message.content arrays hold complete LLM response text) is dropped straight
// away, so the GC reclaims it instead of pinning it via raw. A line whose
// usage or timestamp the folds cannot read is dropped, never an entry the
// folds count wrongly or silently skip.
// [LAW:one-source-of-truth] All callers go through here; no second parse path.
function entryOf(parsed: Record<string, unknown>): LineRead {
  // Claude Code writes a `type` on every record, so a record without one is
  // not one the folds can place.
  const type = parsed.type;
  if (typeof type !== "string") return dropped("names no record type");
  if (type !== "user" && type !== "assistant") return NO_ENTRY;
  const message = parsed.message;
  if (typeof message !== "object" || message === null || Array.isArray(message))
    return dropped("has no message");
  const msg = message as Record<string, unknown>;
  const read = usageOf(msg.usage);
  if (read.kind === "malformed")
    return dropped("has usage whose counts are not numbers");
  const usage = read.kind === "counts" ? read.counts : undefined;
  // A JSON writer spells an absent field as null as readily as by leaving it
  // out, so either is no timestamp.
  if (parsed.timestamp === undefined || parsed.timestamp === null)
    return dropped("is a message with no timestamp");
  const timestamp =
    typeof parsed.timestamp === "string"
      ? new Date(parsed.timestamp)
      : undefined;
  if (timestamp === undefined || Number.isNaN(timestamp.getTime()))
    return dropped("has a timestamp that is not a date");
  const kind = messageKindOf(type, parsed, msg);
  const id = typeof msg.id === "string" ? msg.id : undefined;
  const model = typeof msg.model === "string" ? msg.model : undefined;
  return {
    kind: "entry",
    entry: {
      timestamp,
      kind,
      message: {
        id,
        model,
        usage,
        stopReason:
          typeof msg.stop_reason === "string" ? msg.stop_reason : undefined,
      },
      costUSD: typeof parsed.costUSD === "number" ? parsed.costUSD : undefined,
      isSidechain: parsed.isSidechain === true,
      activity: entryActivity(msg, kind),
      requestId:
        typeof parsed.requestId === "string" ? parsed.requestId : undefined,
    },
  };
}

// [LAW:one-source-of-truth] The one JSON reading of a transcript line: blank
// lines are none, and a line that is not a JSON object is `unparsed`.
// Per line, so no reader holds more than one line's full object at once —
// the entry parse drops it straight away. `reason` says what the line is.
// [LAW:effects-at-boundaries] Pure: a reader that wants the reason logs it.
export type JsonLine =
  | { readonly kind: "blank" }
  | { readonly kind: "object"; readonly value: Record<string, unknown> }
  | { readonly kind: "unparsed"; readonly reason: string };

export function jsonLine(line: string): JsonLine {
  const trimmed = line.trim();
  if (!trimmed) return { kind: "blank" };
  try {
    const value: unknown = JSON.parse(trimmed);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { kind: "object", value: value as Record<string, unknown> }
      : { kind: "unparsed", reason: "is not a JSON object" };
  } catch (parseError) {
    return {
      kind: "unparsed",
      reason: `is not JSON (${parseError instanceof Error ? parseError.message : String(parseError)})`,
    };
  }
}

// [LAW:one-source-of-truth] The one reading of a transcript line: every fold
// and the cache timer's tail scan read a line through here. A projection
// that throws is a defect of the daemon's own, not of the line, so it goes
// up as the fold's fault rather than counting as a line dropped.
export function lineOf(line: string): LineRead {
  return lineReadOf(jsonLine(line));
}

// What a line's JSON reading gives a fold, for a reader that keeps the JSON
// reading for something else as well.
export function lineReadOf(read: JsonLine): LineRead {
  switch (read.kind) {
    case "blank":
      return NO_ENTRY;
    case "unparsed":
      return dropped(read.reason);
    case "object":
      return entryOf(read.value);
  }
}
