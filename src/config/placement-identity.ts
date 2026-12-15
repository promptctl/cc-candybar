// [LAW:one-source-of-truth] What a placement is, for the session state filed
// under it: the preset whose tree holds it, its id, and the segment it
// places. An id is unique only within one preset's tree, so a menu left open
// or a placement being configured is filed under all three. An id kept by a
// hand edit can come to name another segment, whose menus and settings share
// names with the old one's, so even a setting, which reaches its place on
// every arrangement, is filed under the id and the segment together.
//
// [LAW:types-are-the-program] Every part is spelled `escapedIdent`, which emits
// no `.` and no `_`, behind a letter that names its part. A state key is read
// in templates as a field path, whose names cannot lead with a digit, and a
// preset, id or segment may. The letters also make the scope exactly three
// dot-separated parts that parse back to the identity, and no two identities
// meet in one spelling.

import {
  PLACEMENT_SETTING_NS,
  PLACEMENT_VARIABLE_NS,
} from "./reserved-names.js";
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

// [LAW:one-source-of-truth] The one spelling of a scope: each part behind
// the letter that names it, joined by dots, and its one parse back.
const PRESET = "p";
const ID = "d";
const SEGMENT = "s";
const spellScope = (parts: ReadonlyArray<readonly [string, string]>): string =>
  parts.map(([letter, part]) => `${letter}${escapedIdent(part)}`).join(".");
function readScope(
  scope: string,
  letters: readonly string[],
): readonly string[] | undefined {
  const parts = scope.split(".");
  if (parts.length !== letters.length) return undefined;
  const read = parts.map((part, i) =>
    part.startsWith(letters[i]!) ? unescapedIdent(part.slice(1)) : undefined,
  );
  return read.includes(undefined) ? undefined : (read as string[]);
}

export function placementKeyScope(identity: PlacementIdentity): string {
  return spellScope([
    [PRESET, identity.preset],
    [ID, identity.id],
    [SEGMENT, identity.segment],
  ]);
}

// The identity a scope spells, or undefined for a spelling `placementKeyScope`
// never makes.
export function placementOfKeyScope(
  scope: string,
): PlacementIdentity | undefined {
  const read = readScope(scope, [PRESET, ID, SEGMENT]);
  return read && { preset: read[0]!, id: read[1]!, segment: read[2]! };
}

// [LAW:types-are-the-program] A per-segment setting's address: its segment's
// place on the bar in force, the placement's id and the segment it places.
// It names no preset: one address reaches the same place on whichever
// arrangement is drawn, so a level that holds one never has to know which
// arrangements the levels around it supply. State that belongs to one
// arrangement (an open menu, configure mode) stays filed under the full
// identity.
export type PlacementAddress = Omit<PlacementIdentity, "preset">;

export const addressScope = (address: PlacementAddress): string =>
  spellScope([
    [ID, address.id],
    [SEGMENT, address.segment],
  ]);

function addressOfScope(scope: string): PlacementAddress | undefined {
  const read = readScope(scope, [ID, SEGMENT]);
  return read && { id: read[0]!, segment: read[1]! };
}

// [LAW:one-source-of-truth] The one spelling of a placement setting's name
// under a namespace and scope. A built-in look gets a branch of its own, so
// it never meets a segment's own setting literally named "look".
const LOOK_BRANCH = "look.";
function settingName(ns: string, scope: string, setting: string): string {
  const name = setting.slice("look:".length);
  return setting === qualifiedLook(name)
    ? `${ns}${LOOK_BRANCH}${scope}.${name}`
    : `${ns}${scope}.${setting}`;
}

// The session key a per-segment setting's pick is held under, by its
// address. The wrench, authored actions, deals and the session's own file
// all spell it here.
export const placementSettingKey = (
  address: PlacementAddress,
  setting: string,
): string => settingName(PLACEMENT_SETTING_NS, addressScope(address), setting);

// [LAW:parse-dont-validate] The address and setting a key spells, or
// undefined for a key `placementSettingKey` never makes.
export function settingOfKey(
  key: string,
):
  | { readonly address: PlacementAddress; readonly setting: string }
  | undefined {
  if (!key.startsWith(PLACEMENT_SETTING_NS)) return undefined;
  const end = key.lastIndexOf(".");
  const scope = key.slice(PLACEMENT_SETTING_NS.length, end);
  const name = key.slice(end + 1);
  const look = scope.startsWith(LOOK_BRANCH);
  const address = addressOfScope(
    look ? scope.slice(LOOK_BRANCH.length) : scope,
  );
  const setting = look ? qualifiedLook(name) : name;
  return address === undefined ||
    setting === undefined ||
    !IDENTIFIER.test(name)
    ? undefined
    : { address, setting };
}

export const isPlacementSettingKey = (key: string): boolean =>
  settingOfKey(key) !== undefined;

// The variable one arrangement's placement reads its setting through. Two
// arrangements can place one address over different saved values, and every
// arrangement's variables share one map, so the variable is filed under the
// full identity while the key it reads is the address's.
export const placementSettingVariable = (
  placement: PlacementIdentity,
  setting: string,
): string =>
  settingName(PLACEMENT_VARIABLE_NS, placementKeyScope(placement), setting);
