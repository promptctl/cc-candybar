import fs from "node:fs";
import path from "node:path";
import type { CliPlan } from "./cli-plan.js";
import { packageRootOf } from "./daemon/build-currency.js";

const EXIT_VALID = 0;
const EXIT_USAGE = 2;

// `cc-candybar schema` — print the schema so an editor can annotate a config with
// `"$schema": "<this output, saved somewhere>"` (or the stable published URL) for
// autocomplete + structural validation. Emitted from the loader schemas by
// `pnpm gen:schema` into the committed artifact at `<package-root>/schema/`, the
// same place in the published package and a source checkout; served verbatim here.
export function schemaPlan(bundle: string): CliPlan {
  const schemaPath = path.join(
    packageRootOf(bundle),
    "schema",
    "cc-candybar.schema.json",
  );
  // [LAW:no-silent-failure] A schema that cannot be read (absent, EACCES) is
  // reported with the path and the reason, not a misleading top-level render error.
  try {
    return {
      stdout: fs.readFileSync(schemaPath, "utf-8"),
      stderr: "",
      code: EXIT_VALID,
    };
  } catch (e) {
    return {
      stdout: "",
      stderr: `schema: cannot read bundled schema: ${e instanceof Error ? e.message : String(e)}\n`,
      code: EXIT_USAGE,
    };
  }
}
