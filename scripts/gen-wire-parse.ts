#!/usr/bin/env tsx
// Writes the renderer wire's parse from its types (scripts/lib/wire-parse.ts).
// `check:wire` fails while the committed parse differs from what this writes.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { WIRE_PARSE_FILE, wireParseSource } from "./lib/wire-parse.js";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, WIRE_PARSE_FILE);
writeFileSync(out, await wireParseSource(root));
console.log(`gen-wire-parse: wrote ${out}`);
