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

let dir: string;
let file: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "ccb-gen-wire-"));
  file = path.join(dir, "fixture.ts");
  await writeFile(file, FIXTURE);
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
