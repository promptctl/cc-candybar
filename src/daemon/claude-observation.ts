// [LAW:parse-dont-validate] The one reading of what a Claude Code instance
// sent: untrusted JSON in, the plugin's Observation with its conversation
// parsed into a session id, or why not.

import {
  FOCUSES,
  type Focus,
  type Observation,
} from "../../plugin/hooks/observation.js";
import { parseSessionId, type SessionId } from "./foundations/session-id.js";

// What the host heard an instance say. The conversation is the session id the
// instance's statusline requests carry, parsed here once, so the host joins
// the two without asking again whether it is one.
export type HeardSaid =
  | {
      readonly kind: "present";
      readonly focus: Focus;
      readonly conversation: SessionId | null;
    }
  | { readonly kind: "ended" };

export type HeardObservation = Omit<Observation, "said"> & {
  readonly said: HeardSaid;
};

export type ParsedObservation =
  | {
      readonly ok: true;
      readonly observation: HeardObservation;
      // [LAW:no-silent-failure] Fields a newer plugin sent that this build has
      // no place for: the observation is taken, and its reader says which.
      readonly unread: readonly string[];
    }
  | { readonly ok: false; readonly problem: string };

// [LAW:one-source-of-truth] The plugin's own list, so a focus it can send is
// one this host reads.
const FOCUS: ReadonlySet<string> = new Set(FOCUSES);
// A copy id is a short token; past this, the sender is not the plugin.
const MAX_TOKEN = 256;

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

const isToken = (x: unknown): x is string =>
  typeof x === "string" && x.length > 0 && x.length <= MAX_TOKEN;

const counting = (x: unknown, least: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= least;

const unreadOf = (
  record: Record<string, unknown>,
  known: readonly string[],
  at: string,
): string[] =>
  Object.keys(record)
    .filter((key) => !known.includes(key))
    .map((key) => `${at}${key}`);

function saidOf(raw: unknown): HeardSaid | string {
  if (!isRecord(raw)) return "said is not an object";
  if (raw.kind === "ended") return { kind: "ended" };
  if (raw.kind !== "present") return `said.kind ${JSON.stringify(raw.kind)}`;
  if (typeof raw.focus !== "string" || !FOCUS.has(raw.focus))
    return `said.focus ${JSON.stringify(raw.focus)}`;
  if (raw.conversation === null)
    return { kind: "present", focus: raw.focus as Focus, conversation: null };
  const conversation = parseSessionId(raw.conversation);
  if (!conversation.ok) return `said.conversation ${conversation.problem}`;
  return {
    kind: "present",
    focus: raw.focus as Focus,
    conversation: conversation.id,
  };
}

export function parseObservation(body: string): ParsedObservation {
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch (e) {
    return { ok: false, problem: `not JSON: ${(e as Error).message}` };
  }
  if (!isRecord(raw)) return { ok: false, problem: "not an object" };
  if (!counting(raw.pid, 1)) return { ok: false, problem: "pid" };
  if (!isToken(raw.copy)) return { ok: false, problem: "copy" };
  if (!counting(raw.seq, 1)) return { ok: false, problem: "seq" };
  const said = saidOf(raw.said);
  if (typeof said === "string") return { ok: false, problem: said };
  const unread = [
    ...unreadOf(raw, ["pid", "copy", "seq", "said"], ""),
    ...unreadOf(
      raw.said as Record<string, unknown>,
      said.kind === "present" ? ["kind", "focus", "conversation"] : ["kind"],
      "said.",
    ),
  ];
  return {
    ok: true,
    observation: { pid: raw.pid, copy: raw.copy, seq: raw.seq, said },
    unread,
  };
}
