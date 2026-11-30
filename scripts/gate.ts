// The Test gate's last step (.github/workflows/release.yml): every job it waits
// on passed, or this names each one that did not and fails.
//
//   NEEDS='<toJSON(needs)>' MAC_APPS_FOUND=<true|> tsx scripts/gate.ts <mac build job>
import { gateFailures, parseNeeds } from "./lib/gate-verdict";

// [LAW:parse-dont-validate] The gate's one boundary: its inputs are read here
// and parsed into the verdict's types.
const [macBuild] = process.argv.slice(2);
const needs = process.env.NEEDS;
if (!macBuild || !needs)
  throw new Error(
    "usage: NEEDS=<toJSON(needs)> MAC_APPS_FOUND=<true|> gate.ts <mac build job>",
  );
const failed = gateFailures(
  parseNeeds(needs, macBuild),
  process.env.MAC_APPS_FOUND === "true",
);
// One annotation per check: a run's summary shows only an annotation's first
// line.
for (const line of failed) console.log(`::error title=Did not pass::${line}`);
if (failed.length > 0) process.exitCode = 1;
