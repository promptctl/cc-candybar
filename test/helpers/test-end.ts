// The end of the running test, for a wait on what the machine decides: a real
// daemon's boot, a free slot in the machine-wide daemon pool, or a tmux server's
// or its guardian's answer. How long any takes depends on whatever else the
// machine runs, every other worktree's suite included, so such a wait ends when
// it is answered or when its test ends, and the runner's timeout is the one
// bound on it. A fixture's release belongs to its test's end too, which stops
// the test's waits before it releases.

import {
  holdsWithin,
  nameOf,
  type Condition,
  type What,
} from "../../scripts/lib/until";

// What a wait or a release belongs to: a test, the teardown of one, or the
// file. Each captures its scope when it registers, so what ends it is a value
// it holds, not whichever scope is running when it ends.
class Scope {
  readonly #ending = new AbortController();
  readonly #open = new Set<Promise<string | undefined>>();
  readonly #releases: Array<{
    readonly what: string;
    readonly release: () => unknown;
  }> = [];

  constructor(readonly name: string) {}

  // [LAW:single-enforcer] The one wording of a wait its scope stopped.
  // [LAW:no-silent-failure] The caller's promise gets no handler here, so a
  // rejection nobody awaits still fails its test.
  hold<T>(wait: (ended: AbortSignal) => Promise<T>, what: What): Promise<T> {
    const { signal } = this.#ending;
    let settle!: (failure?: string) => void;
    const settled = new Promise<string | undefined>((resolve) => {
      settle = resolve;
    });
    this.#open.add(settled);
    return (async () => {
      try {
        return await wait(signal);
      } catch (error) {
        if (!signal.aborted) throw error;
        const stopped = new Error(
          `${nameOf(what)}: still waiting when ${this.name} ended`,
          { cause: error },
        );
        settle(stopped.message);
        throw stopped;
      } finally {
        this.#open.delete(settled);
        settle();
      }
    })();
  }

  atEnd(what: string, release: () => unknown): void {
    this.#releases.push({ what, release });
  }

  // Its open waits are told to stop, and each one still waiting is named.
  async stop(): Promise<string[]> {
    const open = [...this.#open];
    this.#ending.abort(new Error(`${this.name} ended`));
    return (await Promise.all(open)).filter(
      (failure): failure is string => failure !== undefined,
    );
  }

  // Its releases, the last registered first. A failed one is named, and the
  // rest still run.
  async release(): Promise<string[]> {
    const failed: string[] = [];
    for (const { what, release } of this.#releases.splice(0).reverse()) {
      try {
        await release();
      } catch (error) {
        failed.push(`releasing ${what} failed: ${String(error)}`);
      }
    }
    return failed;
  }
}

export interface TestEnds {
  // A test begins. A teardown still running is stopped and named.
  begin(test: string): Promise<void>;
  // The running test ends: its waits stop, then its releases run.
  finish(): Promise<void>;
  // The file ends, and with it what registered outside a test.
  close(): Promise<void>;
  untilTestEnds<T>(
    wait: (ended: AbortSignal) => Promise<T>,
    what: What,
  ): Promise<T>;
  // The test-end form of a named wait: a condition on what the machine
  // decides, polled until it holds or stopped by its test's end.
  eventually(reached: Condition, what: What): Promise<void>;
  // A fixture's release, run at its test's end, the last registered first.
  atTestEnd(what: string, release: () => unknown): void;
}

// [LAW:no-shared-mutable-globals] One owner of which scope is running, and
// the only writer of it.
export function testEnds(): TestEnds {
  const file = new Scope("the file");
  let running = file;
  // A scope's end, from the moment it begins until its teardown has run.
  let ending:
    | { readonly teardown: Scope; readonly done: Promise<string[]> }
    | undefined;

  // [LAW:no-ambient-temporal-coupling] The one order a scope ends in: its
  // waits stop first and fail by name, then its releases run under a
  // teardown scope of their own, so a release's wait ends at its answer. The
  // hook's timeout bounds the end, and whatever begins next stops one still
  // running.
  function end(scope: Scope): Promise<string[]> {
    const teardown = new Scope(`the teardown of ${scope.name}`);
    const done = (async () => {
      try {
        const stopped = await scope.stop();
        running = teardown;
        return [
          ...stopped,
          ...(await scope.release()),
          ...(await teardown.stop()),
        ];
      } finally {
        ending = undefined;
        running = file;
      }
    })();
    ending = { teardown, done };
    return done;
  }

  // An end its hook's timeout cut off is stopped, and once its releases' own
  // cleanup has run, everything it left is named.
  async function stopUnfinished(): Promise<string[]> {
    if (ending === undefined) return [];
    const { teardown, done } = ending;
    return [
      `${teardown.name} was still running`,
      ...(await teardown.stop()),
      ...(await done),
    ];
  }

  const untilTestEnds = <T>(
    wait: (ended: AbortSignal) => Promise<T>,
    what: What,
  ): Promise<T> => running.hold(wait, what);

  return {
    async begin(test) {
      const left = await stopUnfinished();
      running = new Scope(`the test "${test}"`);
      if (left.length > 0)
        throw new Error(
          `${running.name} began by stopping an earlier end:\n${left.join("\n")}`,
        );
    },
    async finish() {
      const test = running;
      const failed = await end(test);
      if (failed.length > 0)
        throw new Error(`${test.name} ended with:\n${failed.join("\n")}`);
    },
    async close() {
      const failed = [...(await stopUnfinished()), ...(await end(file))];
      if (failed.length > 0)
        throw new Error(`the file ended with:\n${failed.join("\n")}`);
    },
    untilTestEnds,
    eventually: (reached, what) =>
      untilTestEnds(async (ended) => {
        if (!(await holdsWithin(reached, ended))) throw ended.reason;
      }, what),
    atTestEnd: (what, release) => running.atEnd(what, release),
  };
}

const ends = testEnds();
// A wait in a file's beforeAll has no test of its own, so the file's end ends
// it.
beforeEach(() => ends.begin(expect.getState().currentTestName!));
afterEach(() => ends.finish());
afterAll(() => ends.close());

export const { untilTestEnds, eventually, atTestEnd } = ends;
