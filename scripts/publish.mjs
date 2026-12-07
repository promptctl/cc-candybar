#!/usr/bin/env node
// Publishes a release to npm. release.yml's publish job runs it for a pushed
// `v*` tag, with the tag as argv[2].
//
// The tag is the release: semantic-release commits the version and pushes the
// tag, and nothing reaches npm until that push is accepted. So every manifest
// written here lives in the CI checkout only and is never committed.
//
// Rerunning this script for a tag whose packages are already published is SAFE
// and is the recovery for a partial failure: each publish skips a version the
// registry already serves.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { awaitRegistryVisibility, registryState } from "./npm-registry.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function fail(msg) {
  console.error(`publish.mjs: ${msg}`);
  process.exit(1);
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

// [LAW:one-source-of-truth] The platforms are the ones the native client is
// built and staged for, and each package's name is the one its own
// package.json gives it, which is the name npm publishes.
const PLATFORMS = Object.keys(readJson(resolve(ROOT, "npm", "platforms.json")));
const platformDir = (p) => resolve(ROOT, "npm", `cc-candybar-${p}`);

// [LAW:one-source-of-truth] The version is the one semantic-release committed in
// the tagged package.json; the tag must name it, or this is not that release.
const rootPkgPath = resolve(ROOT, "package.json");
const rootPkg = readJson(rootPkgPath);
const version = rootPkg.version;
const tag = process.argv[2];
if (tag !== `v${version}`) fail(`tag ${tag} does not name package.json's version ${version}`);

// [LAW:no-silent-failure] A registry we could not ASK is not a registry that
// says no: on `unchecked` we publish and let `npm publish` arbitrate, because
// npm is the single enforcer of "this version already exists" and refuses a
// duplicate loudly.
function publish(name, dir) {
  const state = registryState(name, version);
  if (state.kind === "serves") {
    console.log(`  skipping ${name}@${version} (already published)`);
    return;
  }
  if (state.kind === "unchecked") {
    console.log(`  could not ask the registry about ${name}@${version} (${state.reason}); publishing and letting npm arbitrate`);
  }
  console.log(`  publishing ${name}@${version}`);
  // [LAW:single-enforcer] Step 0 ran the checks on this tree; a publish's own
  // lifecycle scripts would only run them again on identical files.
  execFileSync("npm", ["publish", "--access", "public", "--ignore-scripts"], { cwd: dir, stdio: "inherit" });
}

// [LAW:one-source-of-truth] The short name is a second name for the main
// package: npx runs the command named like the package, so the package's own
// manifest must install a command of that name. A release that would publish
// a `cndy` that `npx cndy` cannot run stops here, before anything goes out.
const SHORT_NAME = "cndy";
if (rootPkg.bin[SHORT_NAME] !== rootPkg.bin[rootPkg.name.replace(/^@[^/]+\//, "")]) {
  fail(`package.json's bin must run the same entry as "${SHORT_NAME}" and as the main command`);
}

// 0. The checks a publish of the main package would run (its prepublishOnly),
// once, before any package goes out: a platform package published ahead of a
// failed check spends the version, which can never be published again. Its
// build is the dist every package below ships.
execFileSync("npm", ["run", "prepublishOnly"], { cwd: ROOT, stdio: "inherit" });

// 1. The platform packages, each around the binary its build made, which
// scripts/stage-native.ts staged into it only once every one matched. A
// published version can never be replaced, so none goes out while any package
// lacks its binary, whatever ran before this.
for (const p of PLATFORMS) {
  const binPath = resolve(platformDir(p), "bin", "cc-candybar");
  if (!existsSync(binPath)) fail(`missing binary at ${binPath}: scripts/stage-native.ts must stage it before publishing`);
}
const platformPackages = PLATFORMS.map((p) => {
  const pkgPath = resolve(platformDir(p), "package.json");
  const pkg = { ...readJson(pkgPath), version };
  writeJson(pkgPath, pkg);
  publish(pkg.name, platformDir(p));
  return pkg.name;
});

// 2. The main package names the platform packages as optional dependencies, so
// it is published only once the registry serves all four: published sooner, an
// install in the gap silently falls back to the node shim.
const visibility = awaitRegistryVisibility(platformPackages, version, {
  budgetMs: 10 * 60 * 1000,
  pollMs: 10 * 1000,
  log: (m) => console.log(`publish.mjs: ${m}`),
});
if (visibility.kind === "timedOut") {
  fail(
    `the registry did not serve ${visibility.pending.length} platform package(s) at ${version} within 10 minutes: ` +
      visibility.pending.map(({ name, state }) => `${name} (${state.kind}: ${state.reason})`).join(", ") +
      `. Rerunning all of this tag's jobs is safe: publish skips versions the registry already serves.`,
  );
}
const mainManifest = {
  ...rootPkg,
  optionalDependencies: Object.fromEntries(platformPackages.map((name) => [name, version])),
};
writeJson(rootPkgPath, mainManifest);
publish(rootPkg.name, ROOT);

// 3. The same build again under the short name, so `npx cndy` and
// `npm install -g cndy` reach this release without the scope. Only the name
// differs: the same files, version and platform packages, so the two names
// cannot drift.
writeJson(rootPkgPath, { ...mainManifest, name: SHORT_NAME });
publish(SHORT_NAME, ROOT);
