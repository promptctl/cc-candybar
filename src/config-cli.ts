import fs from "node:fs";
import path from "node:path";
import type { CliPlan } from "./cli-plan.js";

const EXIT_VALID = 0;
const EXIT_USAGE = 2;

// [LAW:one-source-of-truth] Read the committed JSON Schema for the config file shape (RawDslConfig),
// or null when the artifact is absent. Pure read, folded by `schemaPlan` into a
// plan that src/cli-plan.ts delivers, so the locate-and-read path is testable.
export function loadSchemaText(bundle: string): string | null {
  const schemaPath = locateSchema(bundle);
  return schemaPath === null ? null : fs.readFileSync(schemaPath, "utf-8");
}

// `cc-candybar schema` — print the schema so an editor can annotate a config with
// `"$schema": "<this output, saved somewhere>"` (or the stable published URL) for
// autocomplete + structural validation. Emitted from the loader schemas by
// `pnpm gen:schema` into the committed artifact; served verbatim here (the
// emitter runs in a source checkout, never at ship time).
export function schemaPlan(bundle: string): CliPlan {
  // [LAW:no-silent-failure] A schema that exists but cannot be read (EACCES, a
  // deletion racing the existsSync in locateSchema) is a distinct failure from
  // schema-not-found — report it as what it is, not a misleading top-level
  // render error.
  let text: string | null;
  try {
    text = loadSchemaText(bundle);
  } catch (e) {
    return {
      stdout: "",
      stderr: `schema: cannot read bundled schema: ${e instanceof Error ? e.message : String(e)}\n`,
      code: EXIT_USAGE,
    };
  }
  if (text === null) {
    return {
      stdout: "",
      stderr:
        "schema: bundled schema not found (expected schema/cc-candybar.schema.json). " +
        "Run `pnpm gen:schema` from a source checkout.\n",
      code: EXIT_USAGE,
    };
  }
  return { stdout: text, stderr: "", code: EXIT_VALID };
}

// [LAW:locality-or-seam] The schema sits at `<package-root>/schema/...`. Walk up
// from the running bundle to the nearest ancestor that holds it, so the package
// and source-checkout layouts aren't special-cased.
// [LAW:one-source-of-truth] The bundle is the file Node loaded, links resolved,
// never the command's own path: a global install's `cc-candybar` and `cndy` are
// links in a bin directory far from the package.
function locateSchema(bundle: string): string | null {
  const rel = path.join("schema", "cc-candybar.schema.json");
  let dir = path.dirname(bundle);
  for (;;) {
    const candidate = path.join(dir, rel);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
