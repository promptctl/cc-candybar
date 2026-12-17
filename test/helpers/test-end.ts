// The end of the running test, for a wait on what the machine decides: a real
// daemon's boot, a free slot in the machine-wide daemon pool, or a tmux server's
// or its guardian's answer. How long any takes depends on whatever else the
// machine runs, every other worktree's suite included, so such a wait ends when
// it is answered or when its test ends, and the test's own timeout is the one
// bound on it. A fixture a test makes is released at that test's end too, after
// its waits have stopped, within that same timeout.

import { beforeEnd } from "../../scripts/lib/before-end";
import { ObservedChanges } from "../../scripts/lib/observed-changes";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  holdsWithin,
  nameOf,
  type Condition,
  type What,
} from "../../scripts/lib/until";

declare global {
  // [LAW:single-enforcer] The test environment owns every test's end
  // (test/helpers/test-ends.cjs, driven by test/helpers/fixture-environment.cjs).
  var testEnds: {
    untilTestEnds<T>(
      test: string | undefined,
      wait: (ended: AbortSignal) => Promise<T>,
      what: () => string,
    ): Promise<T>;
    atTestEnd(
      test: string | undefined,
      what: string,
      release: () => unknown,
    ): void;
    quotedInFailure<Mark>(
      test: string | undefined,
      what: string,
      log: QuotedLog<Mark>,
    ): void;
  };
}

// A log a failing test quotes. `mark` says where the log stands: it is asked
// as the log registers while a test runs, and as each test the file's log
// serves begins, where that test waits for it no longer than its own timeout.
// `since` is the log's lines from a mark on, asked only at the end of a test
// that is failing, ahead of that test's releases. Logs registered under one
// name are one log.
export interface QuotedLog<Mark> {
  mark(): Mark | Promise<Mark>;
  since(mark: Mark): readonly string[] | Promise<readonly string[]>;
}

// [LAW:no-ambient-temporal-coupling] The test this code runs for, as jest
// carries it through that test's own async work, so a body its timeout cut
// off still names its own test. Outside every test, there is none.
const ownTest = (): string | undefined =>
  expect.getState().currentConcurrentTestName?.();

export const untilTestEnds = <T>(
  wait: (ended: AbortSignal) => Promise<T>,
  what: What,
): Promise<T> => testEnds.untilTestEnds(ownTest(), wait, () => nameOf(what));

// The test-end form of a named wait: a condition on what the machine decides,
// polled until it holds or stopped by its test's end.
export const eventually = (reached: Condition, what: What): Promise<void> =>
  untilTestEnds(async (ended) => {
    if (!(await holdsWithin(reached, ended))) throw ended.reason;
  }, what);

// A fixture's release, run at the end of what made it, the last registered
// first: its test's end, or the file's for a fixture made outside every test,
// such as in a beforeAll.
export const atTestEnd = (what: string, release: () => unknown): void =>
  testEnds.atTestEnd(ownTest(), what, release);

// [LAW:nothing-unseen] What the failure of a test says beside its own error:
// under `what`, the lines of `log` since it registered, for the test that
// registered it, or since each test of the file began, for a log registered
// outside every test, such as in a beforeAll. Whatever makes the thing that
// logs registers it, so no test asks for its own. One registered by a body
// whose test has ended is named at the file's end, as its late release is.
export const quotedInFailure = <Mark>(
  what: string,
  log: QuotedLog<Mark>,
): void => testEnds.quotedInFailure(ownTest(), what, log);

// A directory of the running test's own, removed at its end once everything
// made in it, which registered later, has been released.
export function testDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  atTestEnd(`the directory ${dir}`, () =>
    rmSync(dir, { recursive: true, force: true }),
  );
  return dir;
}

// A wait on a producer's notifications, including an answer it already
// recorded before the reader subscribed.
export function testChanges() {
  const changes = new ObservedChanges();
  return {
    notify: () => changes.notify(),
    waitFor: (reached: () => boolean, what: What) =>
      untilTestEnds((end) => changes.until(reached, end), what),
  };
}

// An already-started operation announces its own completion. Its owner
// decides when its answer stops being relevant.
export function testAnswer<T>(answer: Promise<T>, what: What): Promise<T> {
  return untilTestEnds((end) => beforeEnd(answer, end), what);
}
