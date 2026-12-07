// The settings history's shapes: the renderer's history writes them, and the
// host's file stores them (src/daemon/history-file.ts), read by the parse the
// wire reads them with.

import { type SessionId } from "../daemon/foundations/session-id";
import type { LayerRole } from "../config/layer-role";
import type { Change as ConfigChange } from "../config/config-changes";
import type { Asked } from "../utils/outcome";
import { isSettingKey } from "../config/session-key";
import { kept, type Kept } from "../daemon/foundations/stored-file";

// [LAW:types-are-the-program] What a change touched and how to step it each
// way. A session pick holds its two values, `null` for an unset key: undo
// writes `before`, redo writes `after`. A config layer holds the changes that
// take the file back to how the click read it and on to how the click left
// it, each at a setting's address with its text and what was read there
// (src/config/config-changes.ts), so a step costs what the click changed,
// never the file. [LAW:one-source-of-truth] Both are the diff of the click's
// two texts, taken as the click records the step, in the one patch type every
// config write already lands as, so undo is an ordinary guarded write.
// [LAW:single-enforcer] A config layer is named by its role in the session's
// chain and a digest of the file that role resolved to, never by its path
// (spec I-10): a step reaches only a file the chain still names, and only the
// one it was made on.
export type Change =
  | {
      readonly kind: "session";
      readonly key: string;
      readonly before: string | null;
      readonly after: string | null;
    }
  | {
      readonly kind: "layer";
      readonly role: LayerRole;
      readonly digest: string;
      readonly toward: Toward;
    };

// The changes that step a layer to the file as the click read it, and to the
// file as the click left it.
export interface Toward {
  readonly before: readonly ConfigChange[];
  readonly after: readonly ConfigChange[];
}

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

const quoted = (keys: Iterable<string>): string =>
  [...keys].map((k) => `"${k}"`).join(", ");
