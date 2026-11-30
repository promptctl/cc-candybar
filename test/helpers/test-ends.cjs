// [LAW:single-enforcer] The one owner of a test's end: what it stops and what
// it releases. The jest environment drives it from the test events it sees for
// every test, whichever hooks ran or failed, and each wait or release names
// its own test, so none joins whichever test happens to be running.

// What a wait or a release belongs to: a test, the teardown of one, or the file.
class Scope {
  #ending = new AbortController();
  #open = new Set();
  #releases = [];

  constructor(name) {
    this.name = name;
  }

  // [LAW:single-enforcer] The one wording of a wait its scope stopped.
  // [LAW:no-silent-failure] The caller's promise gets no handler here, so a
  // rejection nobody awaits still fails its test.
  hold(wait, what) {
    const { signal } = this.#ending;
    /** @type {PromiseWithResolvers<string | undefined>} */
    const { promise: settled, resolve: settle } = Promise.withResolvers();
    this.#open.add(settled);
    return (async () => {
      try {
        return await wait(signal);
      } catch (error) {
        if (!signal.aborted) throw error;
        const stopped = new Error(
          `${what()}: still waiting when ${this.name} ended`,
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

  // Its open waits are told to stop, and each one still waiting is named.
  async stop() {
    const open = [...this.#open];
    this.#ending.abort(new Error(`${this.name} ended`));
    return (await Promise.all(open)).filter((failure) => failure !== undefined);
  }

  // Its releases, the last registered first. A failed one is named, and the
  // rest still run.
  async release() {
    const failed = [];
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

function testEnds() {
  // Waits outside any test, such as a boot in a file's beforeAll. A file's
  // fixtures are released by the environment's own file-end owner.
  const file = new Scope("the file");
  const running = new Map();
  // [LAW:no-silent-failure] What a test's body registered after its test
  // ended: nothing awaits a body its timeout cut off, so the file's end names
  // each one.
  const late = [];
  const lateReleases = new Set();

  const lateFor = (test, what) => {
    late.push(`${what} registered after the test "${test}" ended`);
    const gone = new Scope(`the test "${test}"`);
    void gone.stop();
    return gone;
  };

  // A release that comes once its test's releases began still runs, at once,
  // and whoever reports that end names it.
  const releaseNow = (what, release, failures, pending) => {
    const releasing = Promise.resolve()
      .then(release)
      .catch((error) =>
        failures.push(`releasing ${what} failed: ${String(error)}`),
      )
      .finally(() => pending.delete(releasing));
    pending.add(releasing);
  };

  return {
    begin(test) {
      if (running.has(test)) throw new Error(`the test "${test}" began twice`);
      running.set(test, {
        scope: new Scope(`the test "${test}"`),
        teardown: undefined,
        refused: [],
        pending: new Set(),
      });
    },

    // [LAW:no-ambient-temporal-coupling] The one order a test ends in: its
    // waits stop first and fail by name, then its releases run under a
    // teardown scope of their own, so a release's wait ends at its answer or
    // at the runner's timeout for the test, whichever comes first.
    async finish(test, timeoutMs) {
      const ending = running.get(test);
      if (ending === undefined)
        throw new Error(`the test "${test}" ended without beginning`);
      const stopped = await ending.scope.stop();
      const teardown = new Scope(`the teardown of ${ending.scope.name}`);
      ending.teardown = teardown;
      const bound = setTimeout(() => void teardown.stop(), timeoutMs);
      try {
        const failed = [
          ...stopped,
          ...(await ending.scope.release()),
          ...(await teardown.stop()),
        ];
        while (ending.pending.size > 0) await Promise.all(ending.pending);
        return [...failed, ...ending.refused];
      } finally {
        clearTimeout(bound);
        running.delete(test);
      }
    },

    async close() {
      await Promise.all(lateReleases);
      return [...late.splice(0), ...(await file.stop())];
    },

    untilTestEnds(test, wait, what) {
      if (test === undefined) return file.hold(wait, what);
      const ending = running.get(test);
      if (ending === undefined) return lateFor(test, what()).hold(wait, what);
      return (ending.teardown ?? ending.scope).hold(wait, what);
    },

    atTestEnd(test, what, release) {
      if (test === undefined)
        throw new Error(
          `${what} was made outside a test, so it is the file's fixture and registers with releaseTestFixture`,
        );
      const ending = running.get(test);
      if (ending === undefined) {
        lateFor(test, `the release of ${what}`);
        releaseNow(what, release, late, lateReleases);
      } else if (ending.teardown !== undefined) {
        ending.refused.push(
          `${what} registered a release while ${ending.teardown.name} ran`,
        );
        releaseNow(what, release, ending.refused, ending.pending);
      } else ending.scope.atEnd(what, release);
    },
  };
}

module.exports = { testEnds };
