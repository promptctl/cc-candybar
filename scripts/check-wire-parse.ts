#!/usr/bin/env tsx
// Guard: the committed wire parse is what `gen:wire` writes from the wire's
// types now (scripts/lib/drift-check.ts).

import { resolve } from "node:path";
import { driftCheck } from "./lib/drift-check.js";
import { WIRE_PARSE_FILE, wireParseSource } from "./lib/wire-parse.js";

const root = resolve(import.meta.dirname, "..");
const current = driftCheck({
  label: "check-wire",
  what: "wire parse",
  file: resolve(root, WIRE_PARSE_FILE),
  command: "pnpm gen:wire",
  now: await wireParseSource(root),
});
process.exitCode = current ? 0 : 1;
