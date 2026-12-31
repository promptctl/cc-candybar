import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";

// Count geometric predicates in a disposable copy of the installed build.
// Stock construction is deliberately excluded from the cut's cost.
const [pkg, scratch] = process.argv.slice(2);
if (!pkg || !scratch) throw Error("expected package and scratch directories");
cpSync(join(pkg, "dist"), scratch, { recursive: true });
writeFileSync(join(scratch, "package.json"), '{"type":"module"}');
const planar = join(scratch, "planar.js");
let source = readFileSync(planar, "utf8");
for (const [signature, counter] of /** @type {const} */ ([
  ["export function onWall(a, b, point) {", "onWall"],
  ["export function turn(a, b, p) {", "turn"],
])) {
  assert.ok(source.includes(signature), `Missing predicate ${counter}`);
  source = source.replace(
    signature,
    `${signature} globalThis.cutCost.${counter}++;`,
  );
}
writeFileSync(planar, source);
// [LAW:one-way-deps] The probe's source imports are statically traceable.
// In the disposable copy they resolve to the instrumented packed modules.
const probe = readFileSync(
  new URL("./cut-cost-probe.mjs", import.meta.url),
  "utf8",
);
const entry = join(scratch, "cut-cost-probe.mjs");
writeFileSync(entry, probe.replaceAll("../src/index.js", "./index.js"));
execFileSync(process.execPath, [entry], { stdio: "inherit" });
