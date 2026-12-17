// [LAW:no-ambient-temporal-coupling] Jest owns each file's runtime, so its
// environment releases the fixtures that runtime created after the final hook.
const path = require("node:path");
const { AsyncLocalStorage } = require("node:async_hooks");
const { trackFilePeriods } = require("./file-periods.cjs");
const { testEnds } = require("./test-ends.cjs");
const { TestEnvironment } = require("jest-environment-node");

class FixtureEnvironment extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.checkPeriods = trackFilePeriods(
      this.global,
      path.relative(config.projectConfig.rootDir, context.testPath),
      context.testPath,
    );
    this.testEnds = testEnds();
    this.hookWaits = new AsyncLocalStorage();
    this.activeHooks = new Map();
    this.setupFailures = new Map();
    this.global.releaseTestFixture = this.testEnds.atFileEnd;
    this.global.testEnds = {
      untilTestEnds: (test, wait, what) => {
        const hook = this.hookWaits.getStore();
        return hook
          ? hook.untilTestEnds(undefined, wait, what)
          : this.testEnds.untilTestEnds(test, wait, what);
      },
      atTestEnd: this.testEnds.atTestEnd,
      quotedInFailure: this.testEnds.quotedInFailure,
    };
  }

  // [LAW:single-enforcer] Every running test starts and ends here, whatever
  // hooks a file declares and whichever of them failed. The test is named by
  // the async context jest runs it in, as a wait or release made inside it
  // names it.
  async handleTestEvent(event, state) {
    // The file's own end is bounded as circus bounds its tests, by the
    // timeout circus holds when the file's run ends.
    this.testTimeout = state.testTimeout;
    // Each hook owns its waits. Fixtures keep their test or file lifetime.
    // A timed-out callback keeps its original scope in later async work.
    const hook = event.hook;
    if (hook) {
      if (event.name === "hook_start") {
        const scope = testEnds(
          `the ${hook.type} hook of "${hook.parent.name}"`,
        );
        this.activeHooks.set(hook, { scope, fn: hook.fn });
        // Preserve arity for callback-style Jest hooks.
        hook.fn = new Proxy(hook.fn, {
          apply: (fn, receiver, args) =>
            this.hookWaits.run(scope, () => Reflect.apply(fn, receiver, args)),
        });
      } else if (
        event.name === "hook_failure" ||
        event.name === "hook_success"
      ) {
        const { scope, fn } = this.activeHooks.get(hook);
        this.activeHooks.delete(hook);
        hook.fn = fn;
        const failed = await scope.close(hook.timeout || state.testTimeout);
        if (failed.length) {
          const error = new Error(failed.join("\n"));
          if (event.test) event.test.errors.push(error);
          else if (hook.type === "afterAll") state.unhandledErrors.push(error);
          else {
            const failures = this.setupFailures.get(hook.parent) ?? [];
            failures.push(error);
            this.setupFailures.set(hook.parent, failures);
          }
        }
      }
      return;
    }
    if (event.name !== "test_started" && event.name !== "test_done") return;
    const sandboxed = /** @type {typeof expect} */ (this.global.expect);
    const test = sandboxed.getState().currentConcurrentTestName?.();
    if (test === undefined)
      throw new Error(`jest named no test for ${event.name}`);
    // Jest awaits both events with no timeout, so the test's start and its
    // end each keep one: the timeout circus holds for the test's body.
    const timeout = event.test.timeout || state.testTimeout;
    if (event.name === "test_started") {
      // Awaited, so the logs the test would quote are marked before its first
      // hook runs.
      await this.testEnds.begin(test, timeout);
      return;
    }
    for (let block = event.test.parent; block; block = block.parent) {
      const errors = this.setupFailures.get(block);
      if (errors) event.test.errors.push(...errors);
    }
    // [LAW:nothing-unseen] A test that has an error by now says what its logs
    // held while it ran, as one more error of its own: jest reports each.
    const failed = await this.testEnds.finish(
      test,
      timeout,
      event.test.errors.length > 0,
      (text) => event.test.errors.push(new Error(text)),
    );
    if (failed.length > 0)
      event.test.errors.push(
        new Error(`the test "${test}" ended with:\n${failed.join("\n")}`),
      );
  }

  // [LAW:no-ambient-temporal-coupling] The sandbox is per file, and this runs
  // after its last test and hook, where an `afterAll` would run before the
  // file's own: its fixtures end here, and the sandbox goes even when one fails.
  /** @override */
  async teardown() {
    const failed = await this.testEnds.close(this.testTimeout);
    /** @type {unknown[]} */
    const failures =
      failed.length > 0
        ? [new Error(`the file ended with:\n${failed.join("\n")}`)]
        : [];
    for (const finish of [this.checkPeriods, () => super.teardown()]) {
      try {
        await finish();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(
        failures,
        failures
          .map(
            (error) => (error instanceof Error && error.stack) || String(error),
          )
          .join("\n"),
      );
    }
  }
}

module.exports = FixtureEnvironment;
