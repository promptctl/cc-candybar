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
// program answers by the directory it is started in
// (test/helpers/scripted-checkout.ts) and reads no environment, so that each
// session's branch, status and PR are read from its own directory is read off
// what the daemon started: every program of a session's read was started in
// that session's directory and handed none of the names scoped to a
// repository. That a real child lacks those names is
// test/integration/proc/launch-env.test.ts.

import fs from "node:fs";
import path from "node:path";

import { GIT_PERIOD_MS } from "../../src/daemon/cache/git";
import { GIT_BOUND } from "../../src/daemon/cache/git-service";
import { reportingClock } from "../../src/daemon/task-throws";
import { hangs } from "../../src/proc/spawner-fake";
import { textOf } from "../../src/render/frame";
import { FORGE_CLI, REPOSITORY_SCOPED_ENV } from "../../src/repository-cli";
import {
  renderRequestOf,
  type RenderAsk,
} from "../../scripts/lib/daemon/requests";
import { scriptedPrograms } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { configFlag, renderBody } from "../helpers/daemon-e2e";
import { heldClock } from "../helpers/held-clock";
import { frameOf, startDaemon } from "../helpers/in-worker-daemon";
import {
  answersIn,
  scriptRead,
  scriptedCheckout,
  startsOf,
  type ForgeState,
} from "../helpers/scripted-checkout";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { drawRecords } from "../helpers/renderers";
import { testDir } from "../helpers/test-end";

// [LAW:one-source-of-truth] The names scoped to a repository that an
// environment carries, by the source's own list.
const scopedIn = (env: NodeJS.ProcessEnv): string[] =>
  REPOSITORY_SCOPED_ENV.filter((name) => env[name] !== undefined);

// [LAW:effects-at-boundaries] A daemon whose time and whose programs are its
// cases': one held clock under the daemon and under the real launcher, whose
// spawner starts only what a case scripted. It is started from an environment
// that names another repository.
function heldDaemon() {
  const prepared = prepareIsolatedDaemonEnv("cc-candybar-pr-e2e");
  const dir = testDir("cc-candybar-pr-e2e-");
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
  const programs = scriptedPrograms(clock);
  const daemon = startDaemon(
    { ...prepared.env, ...otherRepository },
    { clock, renderer: draws.renderer, launcher: programs.launcher },
  );
  return {
    clock,
    daemon,
    otherRepository,
    // What a case scripts its checkout on, every program the daemon has
    // started, the starts of programs nobody scripted, and the owner the
    // daemon built its launcher for.
    programs,
    // The directory each case makes its checkout inside. It is made before
    // the daemon, so it outlives the daemon, which goes on reading a case's
    // checkout after that case.
    dir,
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

// One daemon for the file. Each case reads checkouts of its own, and a
// checkout's answers serve no other checkout's read. So when a case moves the
// clock past the repository's period, which reads every checkout the daemon
// still holds again, each is answered as its own case scripted it.
let held: ReturnType<typeof heldDaemon>;
beforeAll(() => {
  held = heldDaemon();
});

// [LAW:one-source-of-truth] What a branch in a state draws in the PR cell, and
// the PR fact its render names. The two rows more than one case draws are
// named.
type Drawn = readonly [state: ForgeState, cell: string, fact: string];
const OPEN: Drawn = ["OPEN", "pr:open ", "open"];
const MERGED: Drawn = ["MERGED", "pr:merged ", "merged"];

describe("a daemon render carries the branch's PR in every state", () => {
  test.each<Drawn>([
    OPEN,
    MERGED,
    ["CLOSED", "pr:closed ", "closed"],
    ["REUSED", "pr: ", "earlier-merged"],
    ["none", "pr: ", "-"],
    ["denied", "pr: ", "failed"],
  ])("branch %s → %j, pr=%s", async (branch, cell, fact) => {
    const sessionId = `pr-e2e-${branch}`;
    const repo = scriptedCheckout(
      held.programs.spawner,
      path.join(held.dir, `repo-${branch}`),
      answersIn(branch),
    );
    const ask = held.ask(sessionId, repo);
    const before = held.programs.started().length;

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
    // children from names the other repository; each program was started in
    // this checkout and handed an environment, one that carries none of the
    // names scoped to a repository; and every one was scripted. A program
    // nobody scripted is on record with the right directory and a clean
    // environment all the same, so those do not say a start was served.
    const read = held.programs.started().slice(before);
    expect(new Set(read.map(({ bin }) => bin))).toEqual(
      new Set(["git", FORGE_CLI.github.cli]),
    );
    expect(
      held.programs.owners.map(({ inherited }) => new Set(scopedIn(inherited))),
    ).toEqual([new Set(Object.keys(held.otherRepository))]);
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
    expect(held.programs.unscripted()).toEqual([]);
  });
});

// [LAW:no-ambient-temporal-coupling] Neither the status read nor the forge
// lookup says in its arguments which checkout it reads, and the latest
// registration that matches a start serves it. Here two checkouts are scripted
// before either is asked and both are read in one advance, so each draws its
// own state only if each start was served the answers registered for the
// directory it was started in.
test("two checkouts scripted together and read in one advance each draw their own branch and PR", async () => {
  const together = [OPEN, MERGED].map(([state, cell, fact]) => {
    const sessionId = `pr-e2e-together-${state}`;
    const repo = scriptedCheckout(
      held.programs.spawner,
      path.join(held.dir, `repo-together-${state}`),
      answersIn(state),
    );
    return { state, cell, fact, sessionId, ask: held.ask(sessionId, repo) };
  });

  for (const { ask } of together) {
    expect((await held.frameAskedOnce(ask)).pending).toContain("git.branch");
  }
  await held.clock.settle(0);
  for (const { state, cell, fact, sessionId, ask } of together) {
    const frame = await held.frameAskedOnce(ask);
    expect(frame.pending).toEqual([]);
    const out = textOf(frame);
    expect(out).toContain(`b:${state} u:0 `);
    expect(out).toContain(cell);
    expect(held.prFacts(sessionId).at(-1)).toBe(fact);
  }
  expect(held.programs.unscripted()).toEqual([]);
});

// [LAW:no-ambient-temporal-coupling] Whether a checkout's first read answers
// inside its bound is the machine's to decide wherever its programs are real.
// Here the case decides: the status read is a program that never exits, and
// the launcher's own timeout ends it once the case has advanced the clock to
// the read's bound.
test("a checkout whose first read ran to its bound draws every field at its default, and the branch's PR once its period reads it again", async () => {
  const sessionId = "pr-e2e-first-read";
  const { spawner, started } = held.programs;
  const repo = scriptedCheckout(
    spawner,
    path.join(held.dir, "repo-first-read"),
    {
      ...answersIn("OPEN"),
      status: hangs(),
    },
  );
  const ask = held.ask(sessionId, repo);

  expect((await held.frameAskedOnce(ask)).pending).toContain("git.branch");
  // The first request started one status read, which is the one that runs to
  // its bound.
  const firstReads = startsOf(started(), repo, "status");
  expect(firstReads).toHaveLength(1);
  await held.clock.settle(GIT_BOUND);
  // The frame below is a failed read's because the launcher ended the status
  // that did not answer: it signalled the program, and the program has ended.
  for (const status of firstReads) {
    expect(status.signals).not.toEqual([]);
    expect(status.ended).not.toBeNull();
  }
  // The failure is the repository's stored read: nothing is pending, and each
  // field draws its default.
  const failed = await held.frameAskedOnce(ask);
  expect(failed.pending).toEqual([]);
  expect(textOf(failed)).toContain("b: u:0 pr: t: ");

  // A request starts no read. The repository's period does, and this time the
  // status answers.
  scriptRead(spawner, repo, answersIn("OPEN"));
  await held.clock.settle(GIT_PERIOD_MS);
  const read = await held.frameAskedOnce(ask);
  expect(read.pending).toEqual([]);
  const out = textOf(read);
  expect(out).toContain("b:OPEN u:0 ");
  expect(out).toContain("pr:open ");
  expect(out).toContain("t:none");
  expect(held.prFacts(sessionId).at(-1)).toBe("open");
  // The period read every checkout the daemon still holds again, and each
  // start of those reads was served too.
  expect(held.programs.unscripted()).toEqual([]);
});
