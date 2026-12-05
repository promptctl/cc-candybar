#!/usr/bin/env tsx
// Guard: the committed schema is what `gen:schema` emits now, from the
// loader's grammar and the bundled default's segments
// (scripts/lib/drift-check.ts).

import { driftCheck } from "./lib/drift-check.js";
import { bundledConfigSchema, SCHEMA_OUT } from "./gen-schema.js";

const current = driftCheck({
  label: "check-schema",
  what: "schema",
  file: SCHEMA_OUT,
  command: "pnpm gen:schema",
  now: bundledConfigSchema(),
});
process.exitCode = current ? 0 : 1;
