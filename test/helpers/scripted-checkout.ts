// [LAW:one-source-of-truth] A checkout whose programs a case scripts: where the
// daemon finds it on disk, what git and the forge CLI answer for one read of
// it, and the registration of those answers on a fake spawner by the
// checkout's directory. A case that is not about the git reader draws its
// repository values from one of these, on a clock it holds; a real git
// answering the same reads is the git reader's own tests' subject (the files
// eslint.tests.config.mjs lists under "the repository tools").
//
// [LAW:no-ambient-temporal-coupling] Neither the status read nor the forge
// lookup names its checkout in its arguments, so each answer is registered for
// the directory its program is started in. A daemon that reads several
// checkouts in one advance then serves each its own, in whatever order a case
// scripted them, and a read of a directory nobody scripted fails to start as
// a missing binary does, never served another checkout's answers.

import fs from "node:fs";
import path from "node:path";

import {
  exits,
  startedIn,
  type Behaviour,
  type FakeSpawner,
  type Spawn,
} from "../../src/proc/spawner-fake";
import { FORGE_CLI } from "../../src/repository-cli";

// The commit every scripted checkout is on and when it was committed, and a
// commit a branch's name pointed at before.
const HEAD = "4fd3d5e52918a485c260a4b4322ddcb1d0a7a7a9";
const COMMITTED_AT = 1797482840;
const EARLIER = "0000000000000000000000000000000000000000";

// `gh pr view --json number,state,url,headRefOid` for a branch that has a PR:
// one object on a line, its keys in the order gh prints them.
const pullRequest = (state: string, headRefOid: string): Behaviour =>
  exits(
    0,
    `${JSON.stringify({ headRefOid, number: 7, state, url: "https://github.com/x/y/pull/7" })}\n`,
  );
// gh refusing: exit 1, and why on stderr.
const refuses = (why: string): Behaviour => exits(1, "", `${why}\n`);

// [LAW:one-source-of-truth] What the forge CLI answers for the branch of each
// state: a branch named after a gh state has a PR in it whose head is HEAD,
// `REUSED` a merged PR whose head is some earlier commit (the branch name was
// used before), `none` has no PR, and `denied` is an auth failure.
const FORGE = {
  OPEN: pullRequest("OPEN", HEAD),
  MERGED: pullRequest("MERGED", HEAD),
  CLOSED: pullRequest("CLOSED", HEAD),
  REUSED: pullRequest("MERGED", EARLIER),
  none: refuses('no pull requests found for branch "none"'),
  denied: refuses("HTTP 401: Bad credentials"),
} satisfies Record<string, Behaviour>;
export type ForgeState = keyof typeof FORGE;

// A program by its name and subcommand.
const runs =
  (name: string, subcommand: string) =>
  (bin: string, args: readonly string[]): boolean =>
    bin === name && args[0] === subcommand;

// The programs of one read of a checkout: its status, its last commit's time,
// its remotes, and the forge's lookup of its branch's PR.
const READ = {
  status: runs("git", "status"),
  committedAt: runs("git", "log"),
  remotes: runs("git", "config"),
  forge: runs(FORGE_CLI.github.cli, "pr"),
};
type Read = keyof typeof READ;

// What each program of one read answers. The forge's answer is there or not,
// whatever the remotes read says: the type does not hold the two together,
// and the two makers below are how a case gets answers that agree.
export interface Answers {
  readonly status: Behaviour;
  readonly committedAt: Behaviour;
  readonly remotes: Behaviour;
  readonly forge?: Behaviour;
}

// What git prints for a new branch with one commit and nothing to commit,
// whether or not it has a remote it was never pushed to.
const committedOnce = (branch: string) => ({
  status: exits(0, `# branch.oid ${HEAD}\n# branch.head ${branch}\n`),
  committedAt: exits(0, `${COMMITTED_AT}\n`),
});

// A checkout on `state`'s branch, with an origin it was never pushed to,
// beside the forge's answer for that state.
export const answersIn = (state: ForgeState): Answers => ({
  ...committedOnce(state),
  remotes: exits(0, "remote.origin.url git@github.com:x/y.git\n"),
  forge: FORGE[state],
});

// A checkout on `branch` with no remote, as test/helpers/checkout.ts makes one
// with a real git: the remotes read matches nothing, which git reports by
// exiting 1 having printed nothing. Nothing asks a forge about such a
// checkout, so it names no forge answer.
export const answersWithNoRemote = (branch: string): Answers => ({
  ...committedOnce(branch),
  remotes: exits(1),
});

// Scripts one read of the checkout at `repo`. Registrations only accumulate,
// and the latest that matches a start serves it. So scripting a checkout again
// changes what each program the new answers name is answered next, and a
// program they do not name stays as it was scripted before.
//
// [LAW:no-silent-failure] Answers that name no forge answer register none. In
// a checkout no earlier answers gave one, a forge lookup is then a start
// nobody scripted: it fails as a missing binary's does, and is listed among
// the unscripted starts.
export function scriptRead(
  spawner: FakeSpawner,
  repo: string,
  { status, committedAt, remotes, forge }: Answers,
): void {
  spawner.program(startedIn(repo, READ.status), status);
  spawner.program(startedIn(repo, READ.committedAt), committedAt);
  spawner.program(startedIn(repo, READ.remotes), remotes);
  if (forge !== undefined) spawner.program(startedIn(repo, READ.forge), forge);
}

// A checkout at `dir` as the daemon finds one without starting a program: its
// root is the nearest directory that holds a `.git`, and the branch refs under
// it are what its watch opens. The daemon keeps a repository's read by its
// root and reads one it holds again only on its watch or its period, so a case
// that means a first read makes a checkout of its own.
export function scriptedCheckout(
  spawner: FakeSpawner,
  dir: string,
  answers: Answers,
): string {
  fs.mkdirSync(path.join(dir, ".git", "refs", "heads"), { recursive: true });
  scriptRead(spawner, dir, answers);
  return dir;
}

// The starts of one program of the reads of the checkout at `repo`, oldest
// first.
export const startsOf = (
  started: readonly Spawn[],
  repo: string,
  read: Read,
): Spawn[] =>
  started.filter(({ bin, args, options }) =>
    startedIn(repo, READ[read])(bin, args, options),
  );
