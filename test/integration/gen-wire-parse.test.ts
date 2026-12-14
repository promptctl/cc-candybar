// The wire's parse is generated from its types, and generation is the check
// that every type on the wire crosses as JSON: a type that holds something
// JSON would lose or change is refused, naming where, so no parse is
// generated for a line that could not arrive as its type says. A generated
// reader reads a value as its type, or refuses it naming the place.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { wireParseText } from "../../scripts/lib/wire-parse";
import { UNKNOWN, UNKNOWN_FIELDS } from "../../src/renderer-interface/unknown";
import * as wireRead from "../../src/renderer-interface/wire-read";

const FIXTURE = `
export interface Closure { readonly done: () => void }
export interface Seen { readonly seen: ReadonlyMap<string, number> }
export interface Holes { readonly names: readonly (string | undefined)[] }
export interface Deep { readonly a: { readonly b: { readonly c: () => void } } }
export interface Anything { readonly parsed: any }
export interface Unset { readonly env: Readonly<Record<string, string | undefined>> }
export interface Proto { readonly __proto__: string }
export type Rested = readonly [...string[], number];
export interface Unsent { readonly path: undefined }
export interface Unsure { readonly path: string | undefined }
declare const one: unique symbol;
declare const two: unique symbol;
export type Twin = string & { readonly [one]: true } & { readonly [two]: true };
`;

// The marks are the real ones, so a fixture that uses them names the module
// they are declared in.
const MARKS = `import type { Grows, Retires, Unknown } from ${JSON.stringify(
  path.resolve("src/renderer-interface/unknown.js"),
)};`;

const GROWTH = `${MARKS}
export type UnknownItem = Unknown<{ readonly id: number }>;
export type Twice = { readonly kind: "a" } | Unknown | UnknownItem;
export interface Inline {
  readonly item: { readonly kind: "a" } | Unknown<{ readonly id: number }>;
}
export type Untagged = { readonly kind: string } | UnknownItem;
export interface Wide extends Grows { readonly [key: string]: string }
export type Claimed = { readonly kind: "unknown"; readonly id: number } | UnknownItem;
`;

const RETIREMENT = `${MARKS}
export interface Kept extends Retires<"now"> { readonly now: string }
export interface Vague extends Retires<string> { readonly now: string }
`;

// A type of every shape the wire carries.
const SHAPES = `${MARKS}
declare const idBrand: unique symbol;
export type Id = string & { readonly [idBrand]: "Id" };
declare const regionBrand: unique symbol;
export interface Region extends Grows {
  readonly locale: string;
  readonly [regionBrand]: true;
}
declare const placeBrand: unique symbol;
export interface Place {
  readonly name: string;
  readonly [placeBrand]: true;
}
export type UnknownShape = Unknown<{ readonly id: number }>;
export type Shape =
  | { readonly kind: "circle"; readonly id: number; readonly r: number }
  | { readonly kind: "square"; readonly id: number; readonly side: number }
  | UnknownShape;
export interface Inner extends Grows { readonly depth: number }
export interface Nested { readonly inner: Inner }
export interface Moved extends Retires<"was" | "once"> { readonly now: string }
export interface Base { readonly level: "info" | "warn" }
export type Logged = Base & Grows;
export type Step = readonly ["go", number] | readonly ["wait", string, ...number[]];
export interface Everything {
  readonly text: string;
  readonly count: number;
  readonly on: boolean;
  readonly none: null;
  readonly exact: "only";
  readonly level: "low" | "high";
  readonly yes: true;
  readonly maybe?: string;
  readonly never?: undefined;
  readonly list: readonly number[];
  readonly pair: readonly [string, ...number[]];
  readonly byName: Readonly<Record<string, number>>;
  readonly shapes: readonly Shape[];
  readonly nested: Nested;
  readonly moved: Moved;
  readonly logged: Logged;
  readonly steps: readonly Step[];
  readonly either: string | number | null;
  readonly loose: { readonly a: string } | { readonly b: number };
  readonly id: Id;
  readonly region: Region;
  readonly place: Place & Grows;
}
`;

let dir: string;
let file: string;
let growth: string;
let retirement: string;
let shapes: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "ccb-gen-wire-"));
  file = path.join(dir, "fixture.ts");
  growth = path.join(dir, "growth.ts");
  retirement = path.join(dir, "retirement.ts");
  shapes = path.join(dir, "shapes.ts");
  await writeFile(file, FIXTURE);
  await writeFile(growth, GROWTH);
  await writeFile(retirement, RETIREMENT);
  await writeFile(shapes, SHAPES);
});

afterAll(() => rm(dir, { recursive: true, force: true }));

type Reader = (value: unknown) => unknown;

// The readers a generated parse exports, run over the real reads, with each
// brand read by `brands`.
function readersOf(
  source: string,
  brands: Readonly<Record<string, Reader>>,
): Readonly<Record<string, unknown>> {
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const modules: Readonly<Record<string, unknown>> = {
    "./wire-read.js": wireRead,
    "./wire-brands.js": { BRANDS: brands },
  };
  const exports: Record<string, unknown> = {};
  const run = new Function("exports", "require", js) as (
    exports: Record<string, unknown>,
    require: (from: string) => unknown,
  ) => void;
  run(exports, (from) => {
    if (!(from in modules)) throw new Error(`the parse imports ${from}`);
    return modules[from];
  });
  return exports;
}

let readEverything: Reader;

beforeAll(() => {
  const exported = readersOf(
    wireParseText(process.cwd(), [{ file: shapes, type: "Everything" }]),
    { Id: wireRead.string, Region: (value) => value, Place: (value) => value },
  );
  readEverything = exported.readEverything as Reader;
});

const VALID = {
  text: "t",
  count: 2,
  on: false,
  none: null,
  exact: "only",
  level: "high",
  yes: true,
  list: [1, 2],
  pair: ["p", 1, 2],
  byName: { a: 1 },
  shapes: [
    { kind: "circle", id: 1, r: 2 },
    { kind: "hexagon", id: 3, sides: 6 },
  ],
  nested: { inner: { depth: 1, shade: "dark" } },
  moved: { now: "n" },
  logged: { level: "warn", source: "x", line: 3 },
  steps: [
    ["go", 1],
    ["wait", "w", 1, 2],
  ],
  either: 3,
  loose: { b: 1 },
  id: "i",
  region: { locale: "en", calendar: "iso" },
  place: { name: "home", floor: 2 },
};

// A value read from the JSON a peer sent.
const read = (value: unknown): unknown =>
  readEverything(JSON.parse(JSON.stringify(value)));

const refusal = (value: unknown): wireRead.WireUnread => {
  try {
    read(value);
  } catch (thrown) {
    if (thrown instanceof wireRead.WireUnread) return thrown;
    throw thrown;
  }
  throw new Error("the value was read");
};

test.each([
  ["Closure", "Closure › done: () => void is a function"],
  ["Seen", "Seen › seen › "],
  ["Holes", "Holes › names: readonly (string | undefined)[] holds undefined"],
  ["Deep", "Deep › a › b › c: () => void is a function"],
  ["Anything", "Anything › parsed: any says nothing of what crosses"],
  ["Unset", "holds a value at undefined, which JSON drops"],
  ["Proto", "a field named __proto__"],
  ["Rested", "has a rest before its last item"],
  [
    "Unsent",
    "Unsent: path is required but may hold undefined, which JSON drops",
  ],
  [
    "Unsure",
    "Unsure: path is required but may hold undefined, which JSON drops",
  ],
  ["Twin", "carries 2 brands, and a type is read by one parser"],
])("refuses %s, naming where", (type, reason) => {
  expect(() => wireParseText(process.cwd(), [{ file, type }])).toThrow(reason);
});

test.each([
  ["Twice", "a union has 2 forms for a tag it lacks"],
  ["Inline", "is an unknown form with no exported name"],
  ["Untagged", "has no literal kind to be told apart by"],
  ["Wide", "grows by fields and also takes any key"],
  ["Claimed", 'is tagged "unknown", the tag of a form this build lacks'],
])("refuses %s where the wire grows, naming why", (type, reason) => {
  expect(() => wireParseText(process.cwd(), [{ file: growth, type }])).toThrow(
    reason,
  );
});

test.each([
  ["Kept", "has retired now, a field it declares"],
  ["Vague", "names no field it has retired"],
])("refuses %s where a record retires fields, naming why", (type, reason) => {
  expect(() =>
    wireParseText(process.cwd(), [{ file: retirement, type }]),
  ).toThrow(reason);
});

test("reads a value of every shape as its type", () => {
  expect(read(VALID)).toEqual({
    ...VALID,
    shapes: [
      { kind: "circle", id: 1, r: 2 },
      { kind: "unknown", id: 3, named: "hexagon", [UNKNOWN]: "kind" },
    ],
    nested: { inner: { depth: 1, [UNKNOWN_FIELDS]: ["shade"] } },
    logged: { level: "warn", [UNKNOWN_FIELDS]: ["source", "line"] },
    region: { locale: "en", [UNKNOWN_FIELDS]: ["calendar"] },
    place: { name: "home", [UNKNOWN_FIELDS]: ["floor"] },
  });
});

test("reads a field its type lets be absent, present or not", () => {
  expect(read({ ...VALID, maybe: "m" })).toMatchObject({ maybe: "m" });
  expect(read(VALID)).not.toHaveProperty("maybe");
});

test("reads a record that still carries fields it has retired as one that carries none", () => {
  expect(
    read({ ...VALID, moved: { now: "n", was: { any: "shape" }, once: 1 } }),
  ).toEqual(read(VALID));
});

test("keeps every key of a record as its own, __proto__ included", () => {
  const value = readEverything(
    JSON.parse(
      JSON.stringify({ ...VALID, byName: {} }).replace(
        '"byName":{}',
        '"byName":{"__proto__":4,"b":5}',
      ),
    ),
  ) as { readonly byName: Readonly<Record<string, number>> };
  expect(Object.getPrototypeOf(value.byName)).toBe(Object.prototype);
  expect(Object.entries(value.byName)).toEqual([
    ["__proto__", 4],
    ["b", 5],
  ]);
});

test.each([
  {
    value: { ...VALID, version: 1 },
    message: "version: no such field",
    where: "version",
  },
  {
    value: { ...VALID, nested: { inner: { depth: 1 }, more: 1 } },
    message: "nested.more: no such field",
    where: "nested.more",
  },
  {
    value: { ...VALID, moved: { now: "n", will: 1 } },
    message: "moved.will: no such field",
    where: "moved.will",
  },
  {
    value: { ...VALID, text: undefined },
    message: "text: missing",
    where: "text",
  },
  {
    value: { ...VALID, count: "2" },
    message: 'count: expected a finite number, found string "2"',
    where: "count",
  },
  {
    value: { ...VALID, level: "mid" },
    message: 'level: expected one of "low", "high", found string "mid"',
    where: "level",
  },
  {
    value: { ...VALID, never: 1 },
    message: "never: expected no value, found number 1",
    where: "never",
  },
  {
    value: { ...VALID, pair: [] },
    message: "pair: expected at least 1 items, found 0",
    where: "pair",
  },
  {
    value: { ...VALID, steps: [["go", 1, 2]] },
    message: "steps[0]: expected at most 2 items, found 3",
    where: "steps[0]",
  },
  {
    value: { ...VALID, steps: [["jump"]] },
    message: 'steps[0][0]: unknown first item "jump"',
    where: "steps[0][0]",
  },
  {
    value: { ...VALID, shapes: [{ kind: "circle", id: 1 }] },
    message: "shapes[0].r: missing",
    where: "shapes[0].r",
  },
  {
    value: { ...VALID, shapes: [{ kind: 7, id: 1 }] },
    message: "shapes[0].kind: expected a string, found number 7",
    where: "shapes[0].kind",
  },
  {
    value: { ...VALID, either: true },
    message: "either: expected string | number | null, found true",
    where: "either",
  },
  {
    value: { ...VALID, loose: { c: 1 } },
    message: "loose: matched none of its forms",
    where: "loose",
  },
  {
    value: { ...VALID, byName: { PRIVATE: "x" } },
    message: 'byName.PRIVATE: expected a finite number, found string "x"',
    where: "byName[key 1]",
  },
])("refuses $message, naming where", ({ value, message, where }) => {
  const thrown = refusal(value);
  expect(thrown.message).toContain(message);
  expect(thrown.where).toBe(where);
});

// JSON spells no Infinity, but its parse makes one of a literal too large for
// a double, which a peer's line can carry.
test("refuses a number too large for a double, naming where", () => {
  const text = JSON.stringify(VALID).replace('"count":2', '"count":1e400');
  expect(text).toContain('"count":1e400');
  expect(() => readEverything(JSON.parse(text))).toThrow(
    "count: expected a finite number, found number Infinity",
  );
});

test("says a value that is not there is nothing", () => {
  expect(() => wireRead.string(undefined)).toThrow(
    "expected a string, found nothing",
  );
});
