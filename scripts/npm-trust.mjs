#!/usr/bin/env node
// Asks npm whether it takes a publish from this job. release.yml's npm-trust
// job runs it with an OIDC identity outside the npm environment, and the
// registry's URL as argv[2]. It makes the exchange npm's CLI makes before a
// publish (lib/utils/oidc.js), for each package publish ships, and passes
// only if npm refuses every one with its answer for an identity no trusted
// publisher matches.
//
// A token npm hands back is never printed. Any other answer stops the check,
// and so does a request that never gets one.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { packageNames } from "./npm-packages.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** @returns {never} */
function fail(msg) {
  console.log(`::error::${msg}`);
  process.exit(1);
}

const registry = process.argv[2];
if (!registry) fail("usage: npm-trust.mjs <registry URL>");
const {
  ACTIONS_ID_TOKEN_REQUEST_URL: idUrl,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: idBearer,
  NPM_ENVIRONMENT: environment,
} = process.env;
if (!idUrl)
  fail(
    "a pull request from a fork gets no OIDC token, so its run cannot check who npm takes a publish from. Push the branch to this repository and open the pull request from there.",
  );

const idRequest = new URL(idUrl);
idRequest.searchParams.append("audience", `npm:${new URL(registry).hostname}`);
const asked = await fetch(idRequest, {
  headers: { Authorization: `Bearer ${idBearer}` },
});
if (!asked.ok)
  fail(`GitHub gave no OIDC identity: ${asked.status} ${await asked.text()}`);
// [LAW:parse-dont-validate] GitHub's answer is read once, here, into the
// identity every exchange sends.
const { value: identity } = /** @type {{ value?: unknown }} */ (
  await asked.json()
);
if (typeof identity !== "string")
  fail("GitHub's OIDC answer holds no identity");

const REFUSED = {
  status: 404,
  message: "OIDC token exchange error - package not found",
};

const accepted = [];
for (const name of packageNames(ROOT)) {
  const answer = await fetch(
    `${registry}/-/npm/v1/oidc/token/exchange/package/${name.replace("/", "%2f")}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${identity}` },
    },
  );
  const said = await answer.text();
  // [LAW:no-silent-failure] Only npm's refusal of an unmatched identity
  // passes. A malformed identity, an outage and a changed answer each read as
  // something else, so none of them can stand in for a refusal.
  const body = (() => {
    try {
      return JSON.parse(said);
    } catch {
      return null;
    }
  })();
  if (typeof body?.token === "string") accepted.push(name);
  else if (
    answer.status === REFUSED.status &&
    body?.message === REFUSED.message
  )
    console.log(`${name}: refused`);
  else
    fail(
      `${name}: npm answered ${answer.status}, not a refusal: ${said.slice(0, 300)}`,
    );
}
if (accepted.length > 0)
  fail(
    `npm takes a publish of ${accepted.join(", ")} from a job outside the ${environment} environment: a trusted publisher names no environment`,
  );
