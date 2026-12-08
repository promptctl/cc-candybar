// A session's menu visits, which Back steps through: the renderer's
// navigation writes them, and the host's file in the session's directory
// keeps them, read by the parse the wire reads them with.

import type { Asked } from "../utils/outcome";

// One menu key's value in a view. [LAW:types-are-the-program] A list of
// pairs, not a record, so no key a config spells can land on a record's
// prototype.
export interface ViewValue {
  readonly key: string;
  readonly value: string;
}

// The menu keys a visit left and the ones it reached.
export interface StoredVisit {
  readonly from: readonly ViewValue[];
  readonly to: readonly ViewValue[];
}

// [LAW:one-source-of-truth] A session's visits and where Back stands in
// them: the visits before the cursor are the ones Back can take.
export interface StoredNavigation {
  readonly visits: readonly StoredVisit[];
  readonly cursor: number;
}

// [LAW:carrying-cost] The visits one session keeps. The sessions are the
// ones the host handed, which its bound of session directories bounds.
export const MAX_VISITS = 20;

// [LAW:parse-dont-validate] What the shape cannot say, all of which Back's
// search relies on: a timeline holds a visit and no more than are kept, its
// cursor stands within them, and each visit names a key once on each side
// and moves one.
export function storedNavigation(
  navigation: StoredNavigation,
): Asked<StoredNavigation> {
  const { visits, cursor } = navigation;
  if (visits.length === 0) return { kind: "failed", reason: "holds no visit" };
  if (visits.length > MAX_VISITS)
    return {
      kind: "failed",
      reason: `holds ${visits.length} visits, more than the ${MAX_VISITS} kept`,
    };
  if (!(Number.isInteger(cursor) && cursor >= 0 && cursor <= visits.length))
    return {
      kind: "failed",
      reason: `its cursor ${cursor} stands outside its ${visits.length} visits`,
    };
  const unread = visits.findIndex((visit) => visitProblem(visit) !== null);
  return unread === -1
    ? { kind: "ok", value: navigation }
    : {
        kind: "failed",
        reason: `visit ${unread} ${visitProblem(visits[unread]!)}`,
      };
}

function visitProblem({ from, to }: StoredVisit): string | null {
  const left = new Map(from.map(({ key, value }) => [key, value]));
  const reached = new Map(to.map(({ key, value }) => [key, value]));
  if (left.size !== from.length || reached.size !== to.length)
    return "names a key twice";
  const moved =
    left.size !== reached.size ||
    [...left].some(([key, value]) => reached.get(key) !== value);
  return moved ? null : "moves no key";
}
