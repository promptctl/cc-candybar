import schema from "../schema/cc-candybar.schema.json" with { type: "json" };
import type { CliPlan } from "./cli-plan.js";

// [LAW:one-source-of-truth] The schema travels with the CLI that reads this
// config. The installed CLI has no source tree or npm package to read from.
export function schemaPlan(): CliPlan {
  return {
    stdout: JSON.stringify(schema, null, 2) + "\n",
    stderr: "",
    code: 0,
  };
}
