// Run on the universal bundle before it leaves the Mac build. A deployment
// uses git archive, so the checkout under test must be self-contained.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { writeFileSync, readFileSync } = require("node:fs");
const path = require("node:path");
const stage = path.resolve(process.argv[2] ?? "");
const addon = { exports: {} };
process.dlopen(addon, path.join(stage, "process.node"));
const mod = addon.exports;
const repo = path.join(stage, "fixture");
const git = (...args) =>
  execFileSync("git", args, {
    cwd: stage,
    encoding: "utf8",
    stdio: "pipe",
    env: {
      PATH: process.env.PATH,
      HOME: stage,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.org",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.org",
    },
  }).trim();

async function check() {
  const { parent, start } = mod.info(process.pid);
  assert.equal(parent, process.ppid);
  assert(start > 0 && mod.footprint(process.pid) > 0);
  // launchd has no controlling terminal; a tty, when the build has one, is a
  // device path.
  assert.equal(mod.tty(1), null);
  const own = mod.tty(process.pid);
  assert(own === null || /^\/dev\/[^/]+$/.test(own));
  git("init", "-q", "-b", "main", repo);
  const unborn = await mod.checkout(repo);
  assert.equal(unborn.branch, "main");
  assert.equal(unborn.oid, undefined);
  git("-C", repo, "commit", "-qm", "first", "--allow-empty");
  const url = "https://example.org/owner/repo.git";
  git("-C", repo, "remote", "add", "origin", url);
  const linked = path.join(stage, "linked");
  git("-C", repo, "worktree", "add", "-qb", "feature/one", linked);
  git("-C", linked, "config", "branch.feature/one.remote", "origin");
  git("-C", linked, "config", "branch.feature/one.merge", "refs/heads/removed");
  const file = path.join(linked, "edit");
  writeFileSync(file, "staged");
  git("-C", linked, "add", "edit");
  writeFileSync(file, "changed");
  writeFileSync(path.join(linked, "unknown"), "new");
  const index = git(
    "-C",
    linked,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  );
  const before = readFileSync(index);
  const current = await mod.checkout(linked);
  assert.deepEqual(current, {
    branch: "feature/one",
    oid: git("-C", linked, "rev-parse", "HEAD"),
    committedAt: Number(git("-C", linked, "log", "-1", "--format=%ct")),
    upstream: "origin/removed",
    mergeRef: "refs/heads/removed",
    staged: 1,
    unstaged: 1,
    untracked: 1,
    conflicts: 0,
    remoteConfig: `remote.origin.url ${url}\n`,
  });
  assert.deepEqual(readFileSync(index), before);
  git("-C", linked, "config", "branch.feature/one.merge", "refs/pull/42/head");
  assert.equal((await mod.checkout(linked)).mergeRef, "refs/pull/42/head");
  await assert.rejects(mod.checkout(path.join(stage, "missing")));
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
