// The wire's parse is generated from its types, and generation is the check
// that every type on the wire crosses as JSON: a type that holds something
// JSON would lose or change is refused, naming where, so no parse is
// generated for a line that could not arrive as its type says.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { wireParseText } from "../../scripts/lib/wire-parse";

const FIXTURE = `
export interface Closure { readonly done: () => void }
export interface Seen { readonly seen: ReadonlyMap<string, number> }
export interface Holes { readonly names: readonly (string | undefined)[] }
export interface Deep { readonly a: { readonly b: { readonly c: () => void } } }
export interface Anything { readonly parsed: any }
export interface Unset { readonly env: Readonly<Record<string, string | undefined>> }
export interface Plain {
  readonly name?: string;
  readonly sizes: readonly number[];
  readonly none: null;
}
`;

// Where the wire grows: the marks are the real ones, so the fixture names
// the module they are declared in.
const GROWTH = `
import type { Grows, Unknown } from ${JSON.stringify(
  path.resolve("src/renderer-interface/unknown.js"),
)};
export type UnknownItem = Unknown<{ readonly id: number }>;
export type Item = { readonly kind: "a"; readonly id: number } | UnknownItem;
export interface Boot extends Grows { readonly a: string }
export type Twice = { readonly kind: "a" } | Unknown | UnknownItem;
export interface Inline {
  readonly item: { readonly kind: "a" } | Unknown<{ readonly id: number }>;
}
export type Untagged = { readonly kind: string } | UnknownItem;
export interface Wide extends Grows { readonly [key: string]: string }
`;

let dir: string;
let file: string;
let growth: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "ccb-gen-wire-"));
  file = path.join(dir, "fixture.ts");
  growth = path.join(dir, "growth.ts");
  await writeFile(file, FIXTURE);
  await writeFile(growth, GROWTH);
});

afterAll(() => rm(dir, { recursive: true, force: true }));

test.each([
  ["Closure", "Closure › done: () => void is a function"],
  ["Seen", "Seen › seen › "],
  ["Holes", "Holes › names: readonly (string | undefined)[] holds undefined"],
  ["Deep", "Deep › a › b › c: () => void is a function"],
  ["Anything", "Anything › parsed: any says nothing of what crosses"],
  ["Unset", "holds a value at undefined, which JSON drops"],
])("refuses %s, naming where", async (type, reason) => {
  expect(() => wireParseText(process.cwd(), [{ file, type }])).toThrow(reason);
});

test("generates a reader for a record JSON carries", async () => {
  const source = wireParseText(process.cwd(), [{ file, type: "Plain" }]);
  expect(source).toContain("export const readPlain: Read<Plain>");
  expect(source).toContain('...w.optional(o, "name", w.string)');
});

test.each([
  ["Twice", "a union has 2 forms for a tag it lacks"],
  ["Inline", "is an unknown form with no exported name"],
  ["Untagged", "has no literal kind to be told apart by"],
  ["Wide", "grows by fields and also takes any key"],
])("refuses %s where the wire grows, naming why", async (type, reason) => {
  expect(() => wireParseText(process.cwd(), [{ file: growth, type }])).toThrow(
    reason,
  );
});

test("reads a tag none of a union's forms has as the union's unknown form, with the fields every form shares", () => {
  const source = wireParseText(process.cwd(), [{ file: growth, type: "Item" }]);
  expect(source).toContain("default: return read_UnknownItem(v);");
  expect(source).toContain('return w.unknown<UnknownItem>(o, "kind", {');
  expect(source).toContain('id: w.field(o, "id", w.number)');
});

test("reads a record that grows by the fields it has, and names the rest", () => {
  const source = wireParseText(process.cwd(), [{ file: growth, type: "Boot" }]);
  expect(source).toMatch(/\.\.\.w\.unknownFields\(o, C\d+\),\n\s+a: w\.field/);
});
