// The end of the running test, for a wait on what the machine decides: a real
// daemon's boot, a free slot in the machine-wide daemon pool, or a tmux server's
// or its guardian's answer. How long any takes depends on whatever else the
// machine runs, every other worktree's suite included, so such a wait ends when
// it is answered or when its test ends, and the runner's timeout is the one
// bound on it. A wait still open when its test ends is told to stop, and its
// failure fails the test by name once its own cleanup has run.

import { until, type Condition, type What } from "../../scripts/lib/until";

let ending = new AbortController();
const open = new Set<Promise<unknown>>();
let releases: Array<() => unknown> = [];

// [LAW:single-enforcer] The one place a wait is bound to its test's end.
function heldToTestEnd<T>(
  wait: (ended: AbortSignal) => Promise<T>,
): Promise<T> {
  const waiting = wait(ending.signal);
  open.add(waiting);
  const settled = () => open.delete(waiting);
  waiting.then(settled, settled);
  return waiting;
}

export function untilTestEnds<T>(
  wait: (ended: AbortSignal) => Promise<T>,
  what: string,
): Promise<T> {
  return heldToTestEnd((ended) =>
    wait(ended).catch((error: unknown) => {
      if (!ended.aborted) throw error;
      throw new Error(`${what}: ${String(error)}`, { cause: error });
    }),
  );
}

// The test-end form of a named wait: a condition on what the machine decides,
// polled until it holds, or failed by its name once its test ends.
export const eventually = (reached: Condition, what: What): Promise<void> =>
  heldToTestEnd((ended) => until(reached, what, ended));

// A fixture's release, run at its test's end, the last registered first.
export function atTestEnd(release: () => unknown): void {
  releases.push(release);
}

// [LAW:no-ambient-temporal-coupling] A test's releases run before its waits
// are told to stop, so a release's own wait still ends at its answer. One that
// never answers is bounded by this hook's timeout: the test's end then stops
// it, and the release's own cleanup runs. A failed release leaves the rest to
// run and fails the test by name.
async function release(): Promise<void> {
  const due = releases.reverse();
  releases = [];
  const failed: string[] = [];
  for (const each of due) {
    try {
      await each();
    } catch (error) {
      failed.push(String(error));
    }
  }
  if (failed.length > 0) {
    throw new Error(
      `a release failed at its test's end:\n${failed.join("\n")}`,
    );
  }
}

async function end(): Promise<void> {
  const left = [...open];
  ending.abort(new Error("its test ended"));
  ending = new AbortController();
  const failed = (await Promise.allSettled(left)).flatMap((r) =>
    r.status === "rejected" ? [String((r.reason as Error).message)] : [],
  );
  if (failed.length > 0) {
    throw new Error(`a wait outlived its test:\n${failed.join("\n")}`);
  }
}

// Releases come first: jest runs one block's afterEach hooks in the order they
// are declared. A boot in a file's beforeAll has no test of its own, so the
// file's end ends it.
afterEach(release);
afterEach(end);
afterAll(end);
