#!/usr/bin/env tsx
// [LAW:single-enforcer] Guard: the committed wire parse must equal what
// `gen:wire` writes from the wire's types now. Regenerates in memory and
// diffs against the checked-in file. Run by CI and by `prepublishOnly`, so a
// type change without `gen:wire` fails the PR rather than shipping a parse
// that reads lines the types no longer describe. The fix is always
// `pnpm gen:wire`, never an edit to the generated file
// [LAW:one-source-of-truth].

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WIRE_PARSE_FILE, wireParseSource } from "./lib/wire-parse.js";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, WIRE_PARSE_FILE);
// [LAW:no-silent-failure] An unreadable artifact throws its own error.
if (readFileSync(out, "utf8") !== (await wireParseSource(root))) {
  console.error(
    `check-wire: ${WIRE_PARSE_FILE} is stale (it differs from what \`pnpm gen:wire\` writes now).`,
  );
  console.error("Run `pnpm gen:wire` and commit the result.");
  process.exit(1);
}

console.log("check-wire: committed wire parse matches `pnpm gen:wire` output.");
