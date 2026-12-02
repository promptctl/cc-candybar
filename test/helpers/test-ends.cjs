// [LAW:single-enforcer] The one owner of every end in a test file, each
// test's and the file's own: what it stops, what it releases, and how long that
// may take. The jest environment drives it from the test events it sees for
// every test, whichever hooks ran or failed, and each wait or release names
// its own test, so none joins whichever test happens to be running.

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

// A test's or the file's end: the scope its waits and releases belong to, the
// teardown scope its releases wait in once that begins, what its releases have
// yet to finish, and what its end names.
const ending = (name) => ({
  scope: new Scope(name),
  /** @type {Scope | undefined} */
  teardown: undefined,
  /** @type {Map<Promise<unknown>, string>} */
  pending: new Map(),
  /** @type {string[]} */
  failed: [],
});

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
// `ms` of its start: its waits stop and are named, then its releases run under
// a teardown scope of their own, so a release's wait ends at its answer or
// when the bound passes, whichever comes first.
async function finish(end, ms) {
  const teardown = new Scope(`the teardown of ${end.scope.name}`);
  const bound = teardown.signal;
  const timer = setTimeout(() => teardown.end(`ran past its ${ms}ms`), ms);
  try {
    await end.scope.stop(bound, end.failed);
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
    begin(test) {
      if (running.has(test)) throw new Error(`the test "${test}" began twice`);
      running.set(test, ending(`the test "${test}"`));
    },

    async finish(test, ms) {
      const end = running.get(test);
      if (end === undefined)
        throw new Error(`the test "${test}" ended without beginning`);
      try {
        return await finish(end, ms);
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
  };
}

module.exports = { testEnds };
