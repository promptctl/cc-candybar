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
  return `p${escapedIdent(identity.preset)}.${addressScope(identity)}`;
}

// The identity a scope spells, or undefined for a spelling `placementKeyScope`
// never makes.
export function placementOfKeyScope(
  scope: string,
): PlacementIdentity | undefined {
  const cut = scope.indexOf(".");
  const preset = scope.startsWith("p")
    ? unescapedIdent(scope.slice(1, cut))
    : undefined;
  const address = addressOfScope(scope.slice(cut + 1));
  return cut < 0 || preset === undefined || address === undefined
    ? undefined
    : { preset, ...address };
}

// [LAW:one-source-of-truth] Where a per-segment setting lives: the placement
// id and the segment it places, and no preset. One address names the
// setting in every file (`placements.<id>.<segment>.<setting>`), in the
// session's own file and in its key, so a level can hold one segment's
// setting without holding any part of the arrangement, and every preset
// that places the address draws it.
export interface PlacementAddress {
  readonly id: string;
  readonly segment: string;
}

// A per-segment setting: its address and the setting's name there.
export interface PlacementSetting {
  readonly address: PlacementAddress;
  readonly setting: string;
}

// [LAW:one-source-of-truth] The one spelling of an address, which a
// placement's scope extends with its preset.
export const addressScope = ({ id, segment }: PlacementAddress): string =>
  `d${escapedIdent(id)}.s${escapedIdent(segment)}`;

function addressOfScope(scope: string): PlacementAddress | undefined {
  const [id, segment, ...more] = scope.split(".");
  if (
    id === undefined ||
    segment === undefined ||
    more.length > 0 ||
    !id.startsWith("d") ||
    !segment.startsWith("s")
  )
    return undefined;
  const parsedId = unescapedIdent(id.slice(1));
  const parsedSegment = unescapedIdent(segment.slice(1));
  return parsedId === undefined || parsedSegment === undefined
    ? undefined
    : { id: parsedId, segment: parsedSegment };
}

// [LAW:single-enforcer] The one spelling of a per-segment setting's session
// key, shared by the wrench, authored actions and the session's own file; its
// inverse is `placementSettingOfKey`. A qualified look takes a branch of its
// own so the key stays a template field path even when the segment also
// declares a setting literally named "look".
export function placementSettingKey(
  address: PlacementAddress,
  setting: string,
): string {
  return settingAt(addressScope(address), setting);
}

// The variable one preset's placement reads a per-segment setting through:
// the key's spelling under the placement's own scope, since the value
// beneath the pick can differ by preset.
export function placementSettingVariable(
  identity: PlacementIdentity,
  setting: string,
): string {
  return settingAt(placementKeyScope(identity), setting);
}

function settingAt(scope: string, setting: string): string {
  const name = setting.slice("look:".length);
  return setting === qualifiedLook(name)
    ? `${PLACEMENT_DRAFT_NS}look.${scope}.${name}`
    : `${PLACEMENT_DRAFT_NS}${scope}.${setting}`;
}

// [LAW:parse-dont-validate] The setting a key names, or undefined for a key
// `placementSettingKey` never spells.
export function placementSettingOfKey(
  key: string,
): PlacementSetting | undefined {
  const read = settingOf(key, addressOfScope);
  return read && { address: read.scope, setting: read.setting };
}

// [LAW:parse-dont-validate] The placement and setting a session file written
// by a release that filed per-segment picks under their preset holds at
// `placements.<key>`: the spelling `placementSettingVariable` makes, which is
// those releases' key. Undefined for any other spelling.
export function presetSettingOfKey(
  key: string,
):
  | { readonly identity: PlacementIdentity; readonly setting: string }
  | undefined {
  const read = settingOf(key, placementOfKeyScope);
  return read && { identity: read.scope, setting: read.setting };
}

// The inverse of `settingAt`, with the scope read by `scopeOf`.
function settingOf<S>(
  key: string,
  scopeOf: (scope: string) => S | undefined,
): { readonly scope: S; readonly setting: string } | undefined {
  if (!key.startsWith(PLACEMENT_DRAFT_NS)) return undefined;
  const end = key.lastIndexOf(".");
  const scope = key.slice(PLACEMENT_DRAFT_NS.length, end);
  const name = key.slice(end + 1);
  const look = scope.startsWith("look.");
  const parsed = scopeOf(look ? scope.slice("look.".length) : scope);
  const setting = look
    ? qualifiedLook(name)
    : IDENTIFIER.test(name)
      ? name
      : undefined;
  return parsed === undefined || setting === undefined
    ? undefined
    : { scope: parsed, setting };
}

export const isPlacementSetting = (key: string): boolean =>
  placementSettingOfKey(key) !== undefined;
