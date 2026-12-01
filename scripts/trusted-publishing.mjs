#!/usr/bin/env node
// Who can publish the @promptctl packages, as the two settings outside this
// repository decide it. release.yml's trusted-publishing job runs it, with
// an OIDC identity outside the npm environment and the registry's URL as
// argv[2]. It passes only if both hold:
//
// - GitHub's environment for publish admits only a `v*` tag, with no admin
//   bypass. GitHub creates a missing environment with no policy the first
//   time a job names it, so a deleted or widened one lets any ref publish.
// - npm refuses this job's identity for every package a release ships, so
//   its trusted publishers take only the environment's. This is the exchange
//   npm's CLI makes before a publish (lib/utils/oidc.js). npm takes the
//   identity whenever it answers with a success, whatever the body holds, and
//   that body is never printed.
//
// [LAW:no-silent-failure] Each half is judged whatever the other finds, and
// every answer that is not the one a pass needs is printed as its own error.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { releasePackages } from "./npm-packages.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** @returns {never} */
function fail(msg) {
  console.log(`::error::${msg}`);
  process.exit(1);
}

/** @returns {string} */
const setting = (name) => process.env[name] || fail(`${name} is not set`);

const registry =
  process.argv[2] ?? fail("name the registry to ask, as argv[2]");
const environment = setting("NPM_ENVIRONMENT");

// [LAW:parse-dont-validate] What a request got back, read once: whether it
// succeeded, its body as JSON if it is any, and how to say what came back.
// A request that gets no answer is one more answer that is not a pass.
async function ask(url, init) {
  try {
    const answer = await fetch(url, init);
    const said = await answer.text();
    const json = (() => {
      try {
        return JSON.parse(said);
      } catch {
        return undefined;
      }
    })();
    return {
      ok: answer.ok,
      status: answer.status,
      json,
      heard: `${answer.status} ${said.slice(0, 300)}`,
    };
  } catch (error) {
    // fetch says only that it failed; what failed is its cause.
    return {
      ok: false,
      status: undefined,
      json: undefined,
      heard: `no answer (${error instanceof Error ? (error.cause ?? error) : error})`,
    };
  }
}

async function environmentFailures() {
  const api = `${setting("GITHUB_API_URL")}/repos/${setting("GITHUB_REPOSITORY")}/environments/${environment}`;
  const read = async (url) => ({
    url,
    ...(await ask(url, {
      headers: {
        Authorization: `Bearer ${setting("GITHUB_TOKEN")}`,
        Accept: "application/vnd.github+json",
      },
    })),
  });
  const settings = await read(api);
  const policies = await read(`${api}/deployment-branch-policies`);
  const unread = [settings, policies]
    .filter(({ ok, json }) => !ok || json === undefined)
    .map(({ url, heard }) => `GitHub's ${url} answered ${heard}`);
  if (unread.length > 0) return unread;

  const admitted = policies.json.branch_policies?.map(({ name, type }) => ({
    name,
    type,
  }));
  return [
    ...(isDeepStrictEqual(settings.json.deployment_branch_policy, {
      protected_branches: false,
      custom_branch_policies: true,
    })
      ? []
      : [
          `the ${environment} environment admits refs by ${JSON.stringify(settings.json.deployment_branch_policy)}, not by its own policies alone`,
        ]),
    ...(settings.json.can_admins_bypass === false
      ? []
      : [`the ${environment} environment lets admins bypass its policies`]),
    ...(isDeepStrictEqual(admitted, [{ name: "v*", type: "tag" }])
      ? []
      : [
          `the ${environment} environment admits ${JSON.stringify(admitted)}, not the tag v* alone`,
        ]),
  ];
}

const REFUSED = {
  status: 404,
  message: "OIDC token exchange error - package not found",
};

async function npmFailures() {
  const idUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  if (!idUrl)
    return [
      "a pull request from a fork gets no OIDC token, so its run cannot ask npm who it takes a publish from. Push the branch to this repository and open the pull request from there.",
    ];
  const idRequest = new URL(idUrl);
  idRequest.searchParams.append(
    "audience",
    `npm:${new URL(registry).hostname}`,
  );
  const asked = await ask(idRequest, {
    headers: {
      Authorization: `Bearer ${setting("ACTIONS_ID_TOKEN_REQUEST_TOKEN")}`,
    },
  });
  const identity = asked.ok ? asked.json?.value : undefined;
  if (typeof identity !== "string")
    return [`GitHub gave no OIDC identity: it answered ${asked.heard}`];

  // [LAW:no-silent-failure] Only npm's refusal of an unmatched identity
  // passes. A malformed identity, an outage and a changed answer each read
  // as something else, so none can stand in for a refusal; and every package
  // is asked before any verdict, so one package's outage hides no other's
  // acceptance.
  const { platforms, main } = releasePackages(ROOT);
  const answers = [];
  for (const { name } of [...platforms, main]) {
    const answer = await ask(
      `${registry}/-/npm/v1/oidc/token/exchange/package/${name.replace("/", "%2f")}`,
      { method: "POST", headers: { Authorization: `Bearer ${identity}` } },
    );
    answers.push(
      answer.ok
        ? { name, kind: "accepted" }
        : answer.status === REFUSED.status &&
            answer.json?.message === REFUSED.message
          ? { name, kind: "refused" }
          : { name, kind: "unexpected", heard: answer.heard },
    );
  }
  for (const { name, kind } of answers)
    if (kind === "refused") console.log(`${name}: refused`);
  const accepted = answers.filter(({ kind }) => kind === "accepted");
  return [
    ...(accepted.length > 0
      ? [
          `npm takes a publish of ${accepted.map(({ name }) => name).join(", ")} from a job outside the ${environment} environment: a trusted publisher names no environment`,
        ]
      : []),
    ...answers
      .filter(({ kind }) => kind === "unexpected")
      .map(
        ({ name, heard }) => `${name}: npm answered ${heard}, not a refusal`,
      ),
  ];
}

const failures = [...(await environmentFailures()), ...(await npmFailures())];
for (const failure of failures) console.log(`::error::${failure}`);
process.exit(failures.length > 0 ? 1 : 0);
