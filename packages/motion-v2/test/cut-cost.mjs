import assert from "node:assert/strict";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Count geometric predicates in a disposable copy of the installed build.
// Stock construction is deliberately excluded from the cut's cost.
const [pkg, scratch] = process.argv.slice(2);
assert.ok(pkg && scratch);
cpSync(join(pkg, "dist"), scratch, { recursive: true });
writeFileSync(join(scratch, "package.json"), '{"type":"module"}');
const planar = join(scratch, "planar.js");
let source = readFileSync(planar, "utf8");
for (const [signature, counter] of [
  ["export function onWall(a, b, point) {", "onWall"],
  ["export function turn(a, b, p) {", "turn"],
]) {
  assert.ok(source.includes(signature), `Missing predicate ${counter}`);
  source = source.replace(
    signature,
    `${signature} globalThis.cutCost.${counter}++;`,
  );
}
writeFileSync(planar, source);
globalThis.cutCost = { onWall: 0, turn: 0 };
// [LAW:one-way-deps] These modules are the instrumented copy of the packed
// package in the test's temporary directory, outside the repository zones.
// eslint-disable-next-line zones/import-direction
const { Region, area } = await import(
  pathToFileURL(resolve(scratch, "region.js"))
);
// eslint-disable-next-line zones/import-direction
const { cut } = await import(pathToFileURL(resolve(scratch, "cut.js")));
const frame = Symbol("stock");
const p = (x, y) => ({ frame, x, y });
for (const n of [8, 16, 32]) {
  const stock = new Region(
    frame,
    Array.from({ length: n }, (_, i) => [
      p(2 * i, 0),
      p(2 * i + 1, 0),
      p(2 * i + 1, 2),
      p(2 * i, 2),
    ]),
  );
  globalThis.cutCost = { onWall: 0, turn: 0 };
  const parts = cut(stock, p(0, 1), p(1, 1));
  assert.equal(parts.length, 2 * n);
  assert.ok(parts.every((part) => area(part.region) === 1));
  assert.ok(
    globalThis.cutCost.onWall <= 4 * n,
    `rim lookups: ${JSON.stringify(globalThis.cutCost)}`,
  );
  assert.ok(
    globalThis.cutCost.turn <= 32 * n,
    `turns: ${JSON.stringify(globalThis.cutCost)}`,
  );
  console.log(
    JSON.stringify({ n, parts: parts.length, ...globalThis.cutCost }),
  );
}
