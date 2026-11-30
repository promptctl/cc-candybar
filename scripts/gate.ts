// The Test gate's last step (.github/workflows/release.yml): every job it waits
// on passed, or this names each one that did not and fails.
//
//   NEEDS='<toJSON(needs)>' MAC_APPS_VOUCHED=<true|false> tsx scripts/gate.ts <mac build job>
import { gateFailures, parseNeeds } from "./lib/gate-verdict";

// [LAW:parse-dont-validate] The gate's one boundary: its inputs are read here
// and parsed into the verdict's types.
const [macBuild] = process.argv.slice(2);
const needs = process.env.NEEDS;
if (!macBuild || !needs)
  throw new Error(
    "usage: NEEDS=<toJSON(needs)> MAC_APPS_VOUCHED=<true|false> gate.ts <mac build job>",
  );
const parsed = parseNeeds(needs, macBuild);
const vouched = process.env.MAC_APPS_VOUCHED === "true";
// The Mac apps' verdict rests on two facts read in different jobs, so the gate
// states both whatever it decides.
console.log(
  `${parsed.macBuild.job}: ${parsed.macBuild.result}; a passed build ${vouched ? "vouched" : "did not vouch"} for the Mac apps saved under these sources`,
);
const failed = gateFailures(parsed, vouched);
// One annotation per check: a run's summary shows only an annotation's first
// line.
for (const line of failed) console.log(`::error title=Did not pass::${line}`);
if (failed.length > 0) process.exitCode = 1;
