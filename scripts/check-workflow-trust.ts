#!/usr/bin/env tsx
// [LAW:single-enforcer] Guard: no workflow job a credential rests on, by
// holding one or by handing one its outputs, restores the Actions cache
// (scripts/lib/workflow-trust.ts says why). Reads every workflow and every
// local action, so a credential granted, an output read or a cache restored
// anywhere, a local action's steps included, fails the PR that adds it.
// It reads actions, not commands: what a `run` step does is its author's to
// keep off the cache.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";

import {
  parseAction,
  parseWorkflow,
  trustedJobs,
  trustFailures,
} from "./lib/workflow-trust";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (file: string): unknown => parse(readFileSync(path.join(ROOT, file), "utf8"));
const YAML = /\.ya?ml$/;

const workflows = readdirSync(path.join(ROOT, ".github/workflows"))
  .filter((name) => YAML.test(name))
  .map((name) => parseWorkflow(name, read(`.github/workflows/${name}`)));

// Keyed as a step names them: `./` and the action's directory.
const actions = new Map(
  readdirSync(path.join(ROOT, ".github/actions"), { recursive: true, encoding: "utf8" })
    .filter((file) => /^action\.ya?ml$/.test(path.basename(file)))
    .map((file) => {
      const local = `./.github/actions/${path.dirname(file)}`;
      return [local, parseAction(local, read(`.github/actions/${file}`))];
    }),
);

const trusted = trustedJobs(workflows);
for (const { file, job, why } of trusted) console.log(`${file} ${job.id}: ${why.join("; ")}`);

const failed = trustFailures(trusted, actions);
if (failed.length > 0) {
  for (const line of failed) console.error(`check-workflow-trust: ${line}`);
  console.error(
    "A job that holds a credential, or whose outputs reach one, must take what it runs from the registry or its own run: any job on the ref can write the cache it would restore.",
  );
  process.exit(1);
}

console.log(
  `check-workflow-trust: none of the ${trusted.length} jobs that hold a credential, or whose outputs reach one, restores the Actions cache.`,
);
