// Every place a read value holds something another build sent that this
// build has no form for: an item of a form it lacks, or a record's fields it
// lacks. [LAW:single-enforcer] The one walk that finds them, so whatever
// says what this build cannot honour says all of it, at any depth.

import {
  noFormFor,
  UNKNOWN,
  UNKNOWN_FIELDS,
  type Grows,
  type UnknownOwn,
} from "./unknown.js";
import { WIRE_FIELDS } from "./wire-parse.generated.js";
import { dataKey, wherePath, type Step } from "./wire-read.js";

// What this build has no form for, by what it is and its name: a form by
// the field it is told apart by (a `level`, a `kind`) and the value it
// carried there, or a field by its name. At where a refusal would name the
// place, "" at the value's root.
export interface UnknownAt {
  readonly what: string;
  readonly where: string;
  readonly named: string;
}

// [LAW:single-enforcer] A key's step in the place of a read value, as a
// refusal names it: a field the wire declares by its name, and any other
// key, which can itself be private, by its position.
export const stepOf = (key: string, position: number): Step =>
  WIRE_FIELDS.has(key) ? key : dataKey(key, position);

// [LAW:single-enforcer] What `side` has no form for, said in the one
// sentence, at the place the walk found it.
export const noFormAt =
  (side: "daemon" | "renderer") =>
  ({ what, where, named }: UnknownAt): string =>
    `${noFormFor(side, what, named)}${where === "" ? "" : ` at ${where}`}`;

export const unknownsIn = (value: unknown): readonly UnknownAt[] =>
  unknownsAt(value, []);

// [LAW:types-are-the-program] The mark is a symbol JSON never carries, and
// the parse sets it only beside the tag an unknown form carried.
const isUnknownForm = (
  value: object,
): value is UnknownOwn & { readonly [UNKNOWN]: string } => UNKNOWN in value;

const unknownsAt = (value: unknown, path: readonly Step[]): UnknownAt[] => {
  if (typeof value !== "object" || value === null) return [];
  const where = wherePath(path);
  const grown: Grows = value;
  const below: Array<readonly [Step, unknown]> = Array.isArray(value)
    ? value.map((item: unknown, i) => [i, item])
    : Object.entries(value).map(([key, item], position) => [
        stepOf(key, position),
        item,
      ]);
  return [
    ...(isUnknownForm(value)
      ? [{ what: value[UNKNOWN], where, named: value.named }]
      : []),
    ...(grown[UNKNOWN_FIELDS] ?? []).map((named) => ({
      what: "field",
      where,
      named,
    })),
    ...below.flatMap(([step, item]) => unknownsAt(item, [...path, step])),
  ];
};
