// [LAW:one-source-of-truth] What a placement is, for the session state filed
// under it: the preset whose tree holds it, its id, and the segment it
// places. Each part alone falls short. An id is unique only within one
// preset's tree, and an id kept by a hand edit can come to name another
// segment, whose menus and settings share names with the old one's. So state
// keyed by less than all three is read by a placement it was never written
// for.
//
// [LAW:types-are-the-program] Every part is spelled `escapedIdent`, which emits
// no `.` and no `_`, behind a letter that names its part. A state key is read
// in templates as a field path, whose names cannot lead with a digit, and a
// preset, id or segment may. The letters also make the scope exactly three
// dot-separated parts that parse back to the identity, and no two identities
// meet in one spelling.

import { PLACEMENT_DRAFT_NS } from "./reserved-names.js";
import { IDENTIFIER, escapedIdent, unescapedIdent } from "./ident.js";

// [LAW:one-source-of-truth] Authored declarations are identifiers. A qualified
// look name can therefore always address the built-in on a segment whose
// author already used the short name.
export const QUALIFIED_LOOK = {
  seam: "look:seam",
  paletteStyle: "look:paletteStyle",
} as const;

export function qualifiedLook(name: string) {
  return Object.hasOwn(QUALIFIED_LOOK, name)
    ? QUALIFIED_LOOK[name as keyof typeof QUALIFIED_LOOK]
    : undefined;
}

export interface PlacementIdentity {
  readonly preset: string;
  readonly id: string;
  readonly segment: string;
}

export function placementKeyScope(identity: PlacementIdentity): string {
  return `p${escapedIdent(identity.preset)}.d${escapedIdent(identity.id)}.s${escapedIdent(identity.segment)}`;
}

// The identity a scope spells, or undefined for a spelling `placementKeyScope`
// never makes.
export function placementOfKeyScope(
  scope: string,
): PlacementIdentity | undefined {
  const [preset, id, segment, ...more] = scope.split(".");
  if (
    preset === undefined ||
    id === undefined ||
    segment === undefined ||
    more.length > 0 ||
    !preset.startsWith("p") ||
    !id.startsWith("d") ||
    !segment.startsWith("s")
  )
    return undefined;
  const parts = [preset, id, segment].map((part) =>
    unescapedIdent(part.slice(1)),
  );
  return parts.includes(undefined)
    ? undefined
    : {
        preset: parts[0]!,
        id: parts[1]!,
        segment: parts[2]!,
      };
}

// The setting key is shared by the wrench, authored actions and persisted picks.
export function placementDraftKey(
  placement: PlacementIdentity,
  setting: string,
): string {
  // A separate branch keeps the variable a template field path, even when
  // the segment also declares a setting literally named "look".
  const scope = placementKeyScope(placement);
  const name = setting.slice("look:".length);
  return setting === qualifiedLook(name)
    ? `${PLACEMENT_DRAFT_NS}look.${scope}.${name}`
    : `${PLACEMENT_DRAFT_NS}${scope}.${setting}`;
}

export function isPlacementSetting(key: string): boolean {
  if (!key.startsWith(PLACEMENT_DRAFT_NS)) return false;
  const end = key.lastIndexOf(".");
  const scope = key.slice(PLACEMENT_DRAFT_NS.length, end);
  const name = key.slice(end + 1);
  if (scope.startsWith("look."))
    return (
      qualifiedLook(name) !== undefined &&
      placementOfKeyScope(scope.slice("look.".length)) !== undefined
    );
  return IDENTIFIER.test(name) && placementOfKeyScope(scope) !== undefined;
}
