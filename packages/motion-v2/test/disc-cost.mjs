import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { URL } from "node:url";

const [pkg, scratch] = process.argv.slice(2);
if (!pkg || !scratch) throw Error("expected package and scratch directories");
cpSync(join(pkg, "dist"), scratch, { recursive: true });
writeFileSync(join(scratch, "package.json"), '{"type":"module"}');
const probe = readFileSync(
  new URL("./disc-cost-probe.mjs", import.meta.url),
  "utf8",
);
assert.ok(probe.includes("../src/disc-motion.js"));
const entry = join(scratch, "disc-cost-probe.mjs");
writeFileSync(
  entry,
  probe.replaceAll("../src/disc-motion.js", "./disc-motion.js"),
);
execFileSync(process.execPath, [entry], { stdio: "inherit" });
