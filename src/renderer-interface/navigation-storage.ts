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

// [LAW:parse-dont-validate] What the shape cannot say: a cursor stands
// within its visits, and a timeline holding no visit is no state.
export function storedNavigation(
  navigation: StoredNavigation,
): Asked<StoredNavigation> {
  const { visits, cursor } = navigation;
  if (visits.length === 0) return { kind: "failed", reason: "holds no visit" };
  return Number.isInteger(cursor) && cursor >= 0 && cursor <= visits.length
    ? { kind: "ok", value: navigation }
    : {
        kind: "failed",
        reason: `its cursor ${cursor} stands outside its ${visits.length} visits`,
      };
}
