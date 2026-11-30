// The Test gate's last step (.github/workflows/release.yml): every job it waits
// on passed, or this names the ones that did not and fails.
//
//   NEEDS='<toJSON(needs)>' MAC_APPS_SAVED=<true|> tsx scripts/gate.ts <mac build job>
import { gateFailures, parseNeeds } from "./lib/gate-verdict";

const [macBuild] = process.argv.slice(2);
const needs = process.env.NEEDS;
if (!macBuild || !needs)
  throw new Error(
    "usage: NEEDS=<toJSON(needs)> MAC_APPS_SAVED=<true|> gate.ts <mac build job>",
  );
const failed = gateFailures(
  parseNeeds(needs, macBuild),
  process.env.MAC_APPS_SAVED === "true",
);
if (failed.length > 0) {
  console.log(`::error::checks that did not pass:\n${failed.join("\n")}`);
  process.exitCode = 1;
}
