// [LAW:parse-dont-validate] The one reading of what a Claude Code instance
// sent: untrusted JSON in, the plugin's own Observation type out, or why not.

import {
  FOCUSES,
  type Focus,
  type Observation,
  type Said,
} from "../../plugin/hooks/observation.js";

export type ParsedObservation =
  | {
      readonly ok: true;
      readonly observation: Observation;
      // [LAW:no-silent-failure] Fields a newer plugin sent that this build has
      // no place for: the observation is taken, and its reader says which.
      readonly unread: readonly string[];
    }
  | { readonly ok: false; readonly problem: string };

// [LAW:one-source-of-truth] The plugin's own list, so a focus it can send is
// one this host reads.
const FOCUS: ReadonlySet<string> = new Set(FOCUSES);
// A copy id and a conversation id are short tokens; past this, the sender is
// not the plugin.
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

function saidOf(raw: unknown): Said | string {
  if (!isRecord(raw)) return "said is not an object";
  if (raw.kind === "ended") return { kind: "ended" };
  if (raw.kind !== "present") return `said.kind ${JSON.stringify(raw.kind)}`;
  if (typeof raw.focus !== "string" || !FOCUS.has(raw.focus))
    return `said.focus ${JSON.stringify(raw.focus)}`;
  if (raw.conversation !== null && !isToken(raw.conversation))
    return "said.conversation is not an id or null";
  return {
    kind: "present",
    focus: raw.focus as Focus,
    conversation: raw.conversation,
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
