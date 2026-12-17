// [LAW:nothing-unseen] brandon-workflow-mgo2, measured on the daemon's own
// request handling: the branch's PR reaches the bar in whatever state the forge reports it — open,
// merged or closed — and the render event says which (`pr=`), `failed` when the
// forge could not answer, `earlier-<state>` when the forge's PR is an older use
// of the branch's name (REUSED), and `-` when it has none.
//
// [LAW:effects-at-boundaries] git and the forge CLI are programs scripted on
// the fake spawner under the real launcher, and the daemon and that launcher
// read one clock the case holds. So a read's programs answer when its case
// advances the clock, a read's bound passes when its case advances that far,
// and neither happens at any other time. From the launcher's answer on, the
// chain runs as built: launch result → parser → payload → render event. A
// real git answering these reads is the git reader's own tests' subject (the
// files eslint.tests.config.mjs lists under "the repository tools").
//
// The daemon is started from an environment that names another repository (a
// git hook's GIT_DIR, a vcsh shell's GIT_WORK_TREE, a GH_REPO). A scripted
// program answers the same wherever it is started, so that each session's
// branch, status and PR are read from its own directory is read off what the
// daemon started: every program of a session's read was started in that
// session's directory and handed none of the names scoped to a repository.
// That a real child lacks those names is
// test/integration/proc/launch-env.test.ts.

import fs from "node:fs";
import path from "node:path";

import { GIT_PERIOD_MS } from "../../src/daemon/cache/git";
import { GIT_BOUND } from "../../src/daemon/cache/git-service";
import { reportingClock } from "../../src/daemon/task-throws";
import {
  exits,
  hangs,
  type Behaviour,
  type Match,
} from "../../src/proc/spawner-fake";
import { textOf } from "../../src/render/frame";
import { FORGE_CLI, REPOSITORY_SCOPED_ENV } from "../../src/repository-cli";
import {
  renderRequestOf,
  type RenderAsk,
} from "../../scripts/lib/daemon/requests";
import {
  fakeLauncher,
  type FakeLauncher,
} from "../../scripts/lib/draw-fixtures/fake-launcher";
import { configFlag, renderBody } from "../helpers/daemon-e2e";
import { heldClock } from "../helpers/held-clock";
import { frameOf, startDaemon } from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { drawRecords } from "../helpers/renderers";
import { testDir } from "../helpers/test-end";

// The commit every checkout here is on and when it was committed, and a commit
// a branch's name pointed at before.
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
type State = keyof typeof FORGE;

// What each program of one read of a checkout answers.
interface Answers {
  readonly status: Behaviour;
  readonly committedAt: Behaviour;
  readonly remotes: Behaviour;
  readonly forge: Behaviour;
}

// [LAW:one-source-of-truth] What git prints for a checkout on `state`'s
// branch (a new branch with one commit, nothing to commit, and an origin it
// was never pushed to), beside the forge's answer for that state.
const answersIn = (state: State): Answers => ({
  status: exits(0, `# branch.oid ${HEAD}\n# branch.head ${state}\n`),
  committedAt: exits(0, `${COMMITTED_AT}\n`),
  remotes: exits(0, "remote.origin.url git@github.com:x/y.git\n"),
  forge: FORGE[state],
});

// A program by its name and subcommand.
const runs =
  (name: string, subcommand: string): Match =>
  (bin, args) =>
    bin === name && args[0] === subcommand;
const STATUS = runs("git", "status");

// [LAW:one-source-of-truth] The names scoped to a repository that an
// environment carries, by the source's own list.
const scopedIn = (env: NodeJS.ProcessEnv): string[] =>
  REPOSITORY_SCOPED_ENV.filter((name) => env[name] !== undefined);

// [LAW:effects-at-boundaries] A daemon whose time and whose programs are its
// case's: one held clock under the daemon and under the real launcher, whose
// spawner starts only what a case scripted. It is started from an environment
// that names another repository.
function heldDaemon(prefix: string) {
  const prepared = prepareIsolatedDaemonEnv(prefix);
  const dir = testDir(`${prefix}-`);
  const config = path.join(dir, "bar.json5");
  fs.writeFileSync(
    config,
    `{ segments: { pr: { template: 'b:{{ .git.branch }} u:{{ .git.untracked }} pr:{{ .git.prState }} t:{{ .git.tracking }}' } }, root: { h: ['pr'] } }`,
  );
  // The other repository is only named. No program here could read it: one
  // that inherited these names shows them in the record of its start.
  const elsewhere = path.join(dir, "elsewhere");
  const otherRepository = {
    GIT_DIR: path.join(elsewhere, ".git"),
    GIT_WORK_TREE: elsewhere,
    GH_REPO: "other/elsewhere",
  };
  const clock = heldClock(new Date(), reportingClock);
  const draws = drawRecords();
  let built: (FakeLauncher & { inherited: NodeJS.ProcessEnv }) | undefined;
  const daemon = startDaemon(
    { ...prepared.env, ...otherRepository },
    {
      clock,
      renderer: draws.renderer,
      launcher: (owner) => {
        built = { ...fakeLauncher(clock, owner), inherited: owner.inherited };
        return built.launcher;
      },
    },
  );
  if (built === undefined) throw new Error("the daemon built no launcher");
  const { spawner, started, inherited } = built;
  return {
    clock,
    daemon,
    otherRepository,
    // Every program the daemon has started, and the daemon's own environment
    // as its launcher holds it: what a launch that names none of its own
    // inherits from.
    started,
    inherited,
    // The spawner serves a start by its program's name and arguments alone,
    // from the latest registration, and neither the status read nor the forge
    // lookup names its checkout. So a case scripts its own read before its
    // request.
    scripted({ status, committedAt, remotes, forge }: Answers): void {
      spawner.program(STATUS, status);
      spawner.program(runs("git", "log"), committedAt);
      spawner.program(runs("git", "config"), remotes);
      spawner.program(runs(FORGE_CLI.github.cli, "pr"), forge);
    },
    // A checkout as the daemon finds one without starting a program: its root
    // is the nearest directory that holds a `.git`, and the branch refs under
    // it are what its watch opens. One per state: the daemon keeps a
    // repository's read by its root, and reads one it holds again only on its
    // watch or its period.
    checkout(branch: string): string {
      const repo = path.join(dir, `repo-${branch}`);
      fs.mkdirSync(path.join(repo, ".git", "refs", "heads"), {
        recursive: true,
      });
      return repo;
    },
    ask: (sessionId: string, repo: string): RenderAsk =>
      renderBody(sessionId, repo, {}, configFlag(config)),
    // [LAW:no-ambient-temporal-coupling] The frame of one request, asked
    // once. The daemon answers at once from what it holds, and on a held clock
    // what it holds moves only in a case's advance: a value a frame draws
    // pending is answered by advancing the clock, never by asking again. So a
    // case asks once after each advance and says what that frame may still
    // draw pending. A session's first request also declares its checkout,
    // which starts the read.
    frameAskedOnce: (ask: RenderAsk) =>
      frameOf(daemon.daemon, { ...renderRequestOf(ask), encoding: "frame" }),
    // The PR fact each of the session's draws named. The draw the answer came
    // from may have gone plainly and written no event, so it is read from the
    // draw's record, the draw's half of the event.
    prFacts: (sessionId: string) =>
      draws.of(sessionId).map((record) => record.get("pr")),
  };
}

describe("a daemon render carries the branch's PR in every state", () => {
  let held: ReturnType<typeof heldDaemon>;

  beforeAll(() => {
    held = heldDaemon("cc-candybar-pr-e2e");
  });

  // Ahead of the file's end: the worker's environment is this daemon's until
  // it stops, and the case after these starts a daemon of its own.
  afterAll(() => held?.daemon.stop());

  test.each<[State, string, string]>([
    ["OPEN", "pr:open ", "open"],
    ["MERGED", "pr:merged ", "merged"],
    ["CLOSED", "pr:closed ", "closed"],
    ["REUSED", "pr: ", "earlier-merged"],
    ["none", "pr: ", "-"],
    ["denied", "pr: ", "failed"],
  ])("branch %s → %j, pr=%s", async (branch, cell, fact) => {
    const sessionId = `pr-e2e-${branch}`;
    const repo = held.checkout(branch);
    const ask = held.ask(sessionId, repo);
    held.scripted(answersIn(branch));
    const before = held.started().length;

    // [LAW:no-ambient-temporal-coupling] The read is out until this case
    // moves the clock, and its programs answer in that advance.
    expect((await held.frameAskedOnce(ask)).pending).toContain("git.branch");
    await held.clock.settle(0);
    const frame = await held.frameAskedOnce(ask);
    expect(frame.pending).toEqual([]);
    const out = textOf(frame);
    // The branch and the untracked count its status read reported.
    expect(out).toContain(`b:${branch} u:0 `);
    expect(out).toContain(cell);
    // A remote, but no branch here was ever pushed to it.
    expect(out).toContain("t:none");
    expect(held.prFacts(sessionId).at(-1)).toBe(fact);

    // The session's own directory, not the daemon's GIT_DIR's. The read
    // started git and the forge CLI; the environment the daemon starts its
    // children from names the other repository; and each program was started
    // in this checkout and handed an environment, one that carries none of
    // the names scoped to a repository.
    const read = held.started().slice(before);
    expect(new Set(read.map(({ bin }) => bin))).toEqual(
      new Set(["git", FORGE_CLI.github.cli]),
    );
    expect(new Set(scopedIn(held.inherited))).toEqual(
      new Set(Object.keys(held.otherRepository)),
    );
    for (const { bin, args, options } of read) {
      const ran = [bin, ...args].join(" ");
      if (options.env === undefined)
        throw new Error(`${ran} was handed no environment`);
      expect({
        ran,
        cwd: options.cwd,
        scoped: scopedIn(options.env),
      }).toEqual({ ran, cwd: repo, scoped: [] });
    }
  });
});

// [LAW:no-ambient-temporal-coupling] Whether a checkout's first read answers
// inside its bound is the machine's to decide wherever its programs are real.
// Here the case decides: the status read is a program that never exits, and
// the launcher's own timeout ends it once the case has advanced the clock to
// the read's bound.
test("a checkout whose first read ran to its bound draws every field at its default, and the branch's PR once its period reads it again", async () => {
  const held = heldDaemon("cc-candybar-pr-first-read");
  const sessionId = "pr-e2e-first-read";
  const repo = held.checkout("OPEN");
  const ask = held.ask(sessionId, repo);
  held.scripted({ ...answersIn("OPEN"), status: hangs() });

  expect((await held.frameAskedOnce(ask)).pending).toContain("git.branch");
  const status = held.started().find(({ bin, args }) => STATUS(bin, args));
  if (status === undefined)
    throw new Error("the first request started no status read");
  await held.clock.settle(GIT_BOUND);
  // The frame below is a failed read's because the launcher ended the status
  // that did not answer: it signalled the program, and the program has ended.
  expect(status.signals).not.toEqual([]);
  expect(status.ended).not.toBeNull();
  // The failure is the repository's stored read: nothing is pending, and each
  // field draws its default.
  const failed = await held.frameAskedOnce(ask);
  expect(failed.pending).toEqual([]);
  expect(textOf(failed)).toContain("b: u:0 pr: t: ");

  // A request starts no read. The repository's period does, and this time the
  // status answers.
  held.scripted(answersIn("OPEN"));
  await held.clock.settle(GIT_PERIOD_MS);
  const read = await held.frameAskedOnce(ask);
  expect(read.pending).toEqual([]);
  const out = textOf(read);
  expect(out).toContain("b:OPEN u:0 ");
  expect(out).toContain("pr:open ");
  expect(out).toContain("t:none");
  expect(held.prFacts(sessionId).at(-1)).toBe("open");
});
