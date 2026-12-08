// The settings history's shapes: the renderer's history writes them, and the
// host's file stores them (src/daemon/history-file.ts), read by the parse the
// wire reads them with.

import { type SessionId } from "../daemon/foundations/session-id";
import type { LayerRole } from "../config/layer-role";
import {
  undecodedTexts,
  type Change as ConfigChange,
} from "../config/config-changes";
import type { Asked } from "../utils/outcome";
import { isSettingKey } from "../config/session-key";
import { kept, type Kept } from "../daemon/foundations/stored-file";

// [LAW:types-are-the-program] What a change touched and how to step it each
// way. A session pick holds its two values, `null` for an unset key: undo
// writes `before`, redo writes `after`. A config layer holds the changes the
// click made to the file, each at a setting's address with its text and what
// was read there (src/config/config-changes.ts): redo applies them, undo
// their inverse. [LAW:one-source-of-truth] One list, the diff of the click's
// two texts taken as the click records the step, in the one patch type every
// config write already lands as, so undo is an ordinary guarded write. A
// change is as narrow as the diff can make it, so a step holds a whole file
// only where the diff is the whole document: a file created or deleted, one
// that does not parse, or one whose members do not rebuild it.
export type Change =
  | {
      readonly kind: "session";
      readonly key: string;
      readonly before: string | null;
      readonly after: string | null;
    }
  | (LayerTarget & { readonly changes: readonly ConfigChange[] });

// [LAW:single-enforcer] A config layer is named by its role in the session's
// chain and a digest of the file that role resolved to, never by its path
// (spec I-10): a step reaches only a file the chain still names, and only the
// one it was made on.
export interface LayerTarget {
  readonly kind: "layer";
  readonly role: LayerRole;
  readonly digest: string;
}

// The config changes a step's change makes: a layer's, or none.
export const configChangesOf = (change: Change): readonly ConfigChange[] =>
  change.kind === "layer" ? change.changes : [];

export type Step = readonly Change[];

export interface SessionHistory {
  readonly past: readonly Step[];
  readonly future: readonly Step[];
}

export const holdsNothing = ({ past, future }: SessionHistory): boolean =>
  past.length + future.length === 0;

export type HistoryState = Readonly<Record<SessionId, SessionHistory>>;

// [LAW:types-are-the-program] A session change that outlives the renderer is
// a change to a SETTING key, since a placement's draft lives and dies with its
// edit. A key that is not a setting in this build names nothing a
// render reads, so undoing it would spend a click restoring nothing. Those
// changes alone leave, each named in what was dropped, and the keys they
// named come back with what stays; every other change, and every other
// session, stays undoable. A step left empty leaves too.
// [LAW:single-enforcer] What outlives the renderer: the history it hands the
// host, and what a load keeps of a file an older build wrote.
export function withoutRetiredChanges(
  history: SessionHistory,
): Asked<Kept<SessionHistory>> {
  const retired = new Set<string>();
  const keep = (change: Change): boolean => {
    if (change.kind === "layer" || isSettingKey(change.key)) return true;
    retired.add(change.key);
    return false;
  };
  const steps = (list: readonly Step[]): Step[] =>
    list.map((step) => step.filter(keep)).filter((step) => step.length > 0);
  const stripped = { past: steps(history.past), future: steps(history.future) };
  const why = "its changes are to a key that is not a setting in this build";
  // A session left holding nothing is refused, so it takes no place in the
  // bound.
  if (holdsNothing(stripped))
    return {
      kind: "failed",
      reason:
        retired.size > 0
          ? `holds only changes to ${quoted(retired)}, not a setting in this build`
          : "holds nothing to undo or redo",
    };
  return kept(
    stripped,
    [...retired].map((key) => ({ part: key, why })),
  );
}

// [LAW:parse-dont-validate] A history as a load keeps it from its file: every
// setting text its layer steps carry decodes, since undo compares each as a
// value, and a file holding one that does not is refused, naming where. Then
// what outlives the renderer (`withoutRetiredChanges`).
export function storedHistory(
  history: SessionHistory,
): Asked<Kept<SessionHistory>> {
  const decoded = decodedHistory(history);
  return decoded.kind === "ok" ? withoutRetiredChanges(decoded.value) : decoded;
}

// [LAW:parse-dont-validate] Every setting text a history's layer steps
// carry decodes, since undo compares each as a value: an open edit's
// history, whose steps can be a draft's own, is held to this alone.
export function decodedHistory(history: SessionHistory): Asked<SessionHistory> {
  for (const list of ["past", "future"] as const)
    for (const [i, step] of history[list].entries())
      for (const [j, change] of step.entries())
        for (const [k, configChange] of configChangesOf(change).entries()) {
          const [text] = undecodedTexts(configChange);
          if (text !== undefined)
            return {
              kind: "failed",
              reason: `${list}[${i}][${j}].changes[${k}] holds a setting that is not JSON5: ${JSON.stringify(text).slice(0, 80)}`,
            };
        }
  return { kind: "ok", value: history };
}

const quoted = (keys: Iterable<string>): string =>
  [...keys].map((k) => `"${k}"`).join(", ");
