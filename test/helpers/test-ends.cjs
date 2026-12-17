// [LAW:single-enforcer] The one owner of every end in a test file, each
// test's and the file's own: what it stops, what a failing test quotes, what
// it releases, and how long that may take. The jest environment drives it from
// the test events it sees for every test, whichever hooks ran or failed, and
// each wait, log or release names its own test, so none joins whichever test
// happens to be running.

// [LAW:no-silent-failure] One step of an end, awaited until it settles or its
// bound passes, and named in `failed` if it failed or was still running then.
// Jest awaits the events that drive an end with no timeout, so this is the one
// bound on it. The bound's next turn is still in time: a wait told to stop
// ends there, and a release reached once the bound has passed still runs.
async function step(run, bound, name, failed) {
  const { promise: late, resolve } = Promise.withResolvers();
  const pass = () =>
    setImmediate(() =>
      resolve(`${name()}: still running when ${bound.reason.message}`),
    );
  if (bound.aborted) pass();
  else bound.addEventListener("abort", pass, { once: true });
  try {
    const failure = await Promise.race([
      Promise.resolve()
        .then(run)
        .catch((error) => `${name()} failed: ${String(error)}`),
      late,
    ]);
    if (failure !== undefined) failed.push(failure);
  } finally {
    bound.removeEventListener("abort", pass);
  }
}

// What a wait or a release belongs to: a test, the file, or the teardown of
// either.
class Scope {
  #ending = new AbortController();
  #open = new Map();
  #releases = [];

  constructor(name) {
    this.name = name;
  }

  get signal() {
    return this.#ending.signal;
  }

  // [LAW:single-enforcer] The one wording of a wait its scope stopped.
  // [LAW:no-silent-failure] The caller's promise gets no handler here, so a
  // rejection nobody awaits still fails its test.
  hold(wait, what) {
    const { signal } = this.#ending;
    /** @type {PromiseWithResolvers<string | undefined>} */
    const { promise: settled, resolve: settle } = Promise.withResolvers();
    this.#open.set(settled, what);
    return (async () => {
      try {
        return await wait(signal);
      } catch (error) {
        if (!signal.aborted) throw error;
        // The operation can say which part was outstanding (for example the
        // pool slot, or a bound daemon that never answered its first request).
        const cause = error && typeof error === "object" ? error : null;
        const cancelled = cause && "name" in cause && cause.name === "AbortError";
        const detail = error !== signal.reason && !cancelled
          ? `: ${cause && "message" in cause ? cause.message : String(error)}` : "";
        const stopped = new Error(
          `${what()}: still waiting when ${signal.reason.message}${detail}`,
          { cause: error },
        );
        settle(stopped.message);
        throw stopped;
      } finally {
        this.#open.delete(settled);
        settle(undefined);
      }
    })();
  }

  atEnd(what, release) {
    this.#releases.push({ what, release });
  }

  end(why = "ended") {
    this.#ending.abort(new Error(`${this.name} ${why}`));
  }

  // Its open waits are told to stop, and each one still waiting is named.
  async stop(bound, failed) {
    const open = [...this.#open];
    this.end();
    await Promise.all(
      open.map(([settled, what]) => step(() => settled, bound, what, failed)),
    );
  }

  // Its releases, the last registered first. A failed one is named, and the
  // rest still run.
  async release(bound, failed) {
    for (const { what, release } of this.#releases.splice(0).reverse())
      await step(
        async () => {
          await release();
        },
        bound,
        () => `releasing ${what}`,
        failed,
      );
  }
}

/**
 * A log a failing test quotes, such as a daemon's: where it stands now, and
 * its lines since a mark.
 * @typedef {{ mark(): unknown, since(mark: any): unknown }} Log
 */

// Logs under one name are one log, each behind a writer of its own that it
// waits for (two daemons writing one file). So they are asked in turn and the
// last answer stands: it was read once every writer had settled.
async function lastAnswer(logs, ask) {
  let answer;
  for (const log of logs) answer = await ask(log);
  return answer;
}

// [LAW:no-silent-failure] Where a log stands now, asked before this returns.
// A mark that cannot be taken is kept as its failure, which a failing test's
// end names where it would have read from the mark; a passing test never asks.
const markOf = (logs) =>
  lastAnswer(logs, (log) => log.mark()).then(
    (mark) => ({ mark }),
    (error) => ({ error }),
  );

// [LAW:no-ambient-temporal-coupling] The mark a test's start waits for. Jest
// awaits that start with no timeout, as it awaits an end, so this wait has a
// bound too: a mark still being taken `ms` after `who` began is kept as its
// failure, as one that throws is, and the test begins.
function markWithin(logs, ms, who) {
  const { promise: late, resolve: pass } = Promise.withResolvers();
  const timer = setTimeout(
    () =>
      pass({
        error: new Error(
          `its mark was still being taken ${ms}ms after ${who} began`,
        ),
      }),
    ms,
  );
  const marked = Promise.race([markOf(logs), late]);
  void marked.then(() => clearTimeout(timer));
  return marked;
}

// A test's or the file's end: the scope its waits and releases belong to, the
// teardown scope its releases wait in once that begins, what its releases have
// yet to finish, what its end names, and what a test quotes if it fails: by
// name, the logs it reads and where they stood when it began to.
const ending = (name) => ({
  scope: new Scope(name),
  /** @type {Scope | undefined} */
  teardown: undefined,
  /** @type {Map<Promise<unknown>, string>} */
  pending: new Map(),
  /** @type {string[]} */
  failed: [],
  /** @type {Map<string, { marked: ReturnType<typeof markOf>, logs: Log[] }>} */
  quotes: new Map(),
});

// A log a test quotes if it fails, from where it stands now. Under a name the
// test quotes already it is that log again, read from the mark the name has.
function quoteFrom(end, what, log) {
  const quoted = end.quotes.get(what);
  if (quoted === undefined)
    end.quotes.set(what, { marked: markOf([log]), logs: [log] });
  else quoted.logs.push(log);
}

// A release that comes once its end's releases began still runs, at once, and
// that end waits for it and names it.
function releaseNow(end, what, release) {
  const releasing = Promise.resolve()
    .then(release)
    .catch((error) =>
      end.failed.push(`releasing ${what} failed: ${String(error)}`),
    )
    .finally(() => end.pending.delete(releasing));
  end.pending.set(releasing, what);
}

function register(end, what, release) {
  if (end.teardown === undefined) return end.scope.atEnd(what, release);
  end.failed.push(
    `${what} registered a release while ${end.teardown.name} ran`,
  );
  releaseNow(end, what, release);
}

// [LAW:no-ambient-temporal-coupling] The one order an end runs in, all within
// `ms` of its start: its waits stop and are named, a failing test's logs are
// read, then its releases run under a teardown scope of their own, so a
// release's wait ends at its answer or when the bound passes, whichever comes
// first. The logs are read ahead of the releases because a release can remove
// one: a daemon's directory goes at its test's end, its log with it.
/**
 * @param {boolean} [failing] Whether it had failed already as its end began.
 * @param {(text: string) => void} [quote] Told what each log held.
 */
async function finish(end, ms, failing = false, quote = () => {}) {
  const teardown = new Scope(`the teardown of ${end.scope.name}`);
  const bound = teardown.signal;
  const timer = setTimeout(() => teardown.end(`ran past its ${ms}ms`), ms);
  try {
    await end.scope.stop(bound, end.failed);
    // [LAW:nothing-unseen] A test is failing when it had failed as its end
    // began, or when its end has just named a wait of its that it stopped. A
    // passing test's end asks nothing of a log: its logs were marked as it
    // began and are not read again. A log with no line since adds nothing.
    const read = failing || end.failed.length > 0 ? [...end.quotes] : [];
    for (const [what, { marked, logs }] of read)
      await step(
        async () => {
          const from = await marked;
          if ("error" in from) throw from.error;
          const lines = await lastAnswer(logs, (log) => log.since(from.mark));
          if (lines.length > 0)
            quote(`${what} while ${end.scope.name} ran:\n${lines.join("\n")}`);
        },
        bound,
        () => `reading ${what}`,
        end.failed,
      );
    end.teardown = teardown;
    await end.scope.release(bound, end.failed);
    await step(
      async () => {
        while (end.pending.size > 0) await Promise.all(end.pending.keys());
      },
      bound,
      () => `releasing ${[...end.pending.values()].join(", ")}`,
      end.failed,
    );
    await teardown.stop(bound, end.failed);
    return end.failed;
  } finally {
    clearTimeout(timer);
  }
}

function testEnds(name = "the file") {
  const file = ending(name);
  const running = new Map();
  // The logs registered outside every test, by name: each test of the file
  // quotes them from where they stand as it begins.
  /** @type {Map<string, Log[]>} */
  const fileLogs = new Map();

  // [LAW:no-silent-failure] What a test's body registers after its test
  // ended: nothing awaits a body its timeout cut off, so the file's end names
  // each one against the test it came from.
  const lateFor = (test, what) => {
    file.failed.push(`${what} registered after the test "${test}" ended`);
    const gone = new Scope(`the test "${test}"`);
    gone.end();
    return gone;
  };

  return {
    // Settles once the file's logs are marked for this test, so nothing the
    // test does, its first hook included, is logged ahead of its marks. `ms`
    // is the test's timeout, and the longest this waits for a mark.
    begin(test, ms) {
      if (running.has(test)) throw new Error(`the test "${test}" began twice`);
      const end = ending(`the test "${test}"`);
      running.set(test, end);
      for (const [what, logs] of fileLogs)
        end.quotes.set(what, {
          marked: markWithin(logs, ms, end.scope.name),
          logs: [...logs],
        });
      return Promise.all(
        [...end.quotes.values()].map(({ marked }) => marked),
      ).then(() => {});
    },

    /**
     * @param {string} test
     * @param {number} ms
     * @param {boolean} [failing] Whether the test has an error already.
     * @param {(text: string) => void} [quote] Told what each log the test
     *   quotes held, if the test is failing.
     */
    async finish(test, ms, failing, quote) {
      const end = running.get(test);
      if (end === undefined)
        throw new Error(`the test "${test}" ended without beginning`);
      try {
        return await finish(end, ms, failing, quote);
      } finally {
        running.delete(test);
      }
    },

    close: (ms) => finish(file, ms),

    untilTestEnds(test, wait, what) {
      const end = test === undefined ? file : running.get(test);
      if (end === undefined) return lateFor(test, what()).hold(wait, what);
      return (end.teardown ?? end.scope).hold(wait, what);
    },

    atTestEnd(test, what, release) {
      const end = test === undefined ? file : running.get(test);
      if (end !== undefined) return register(end, what, release);
      lateFor(test, `the release of ${what}`);
      releaseNow(file, what, release);
    },

    atFileEnd: (what, release) => register(file, what, release),

    // [LAW:nothing-unseen] What a failing test's failure quotes, under `what`:
    // the lines of `log` since the test began, or since the log registered
    // while the test ran. A log registered outside every test is the file's,
    // quoted by each test running now or begun later. One that comes once its
    // test has ended has no failure left to be quoted in, so the file's end
    // names it, as it names a wait or a release that came as late.
    /**
     * @param {string | undefined} test
     * @param {string} what
     * @param {Log} log
     */
    quotedInFailure(test, what, log) {
      if (test === undefined) {
        fileLogs.set(what, [...(fileLogs.get(what) ?? []), log]);
        for (const end of running.values()) quoteFrom(end, what, log);
        return;
      }
      const end = running.get(test);
      if (end === undefined) lateFor(test, `the quote of ${what}`);
      else quoteFrom(end, what, log);
    },
  };
}

module.exports = { testEnds };
