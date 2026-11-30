// [LAW:no-ambient-temporal-coupling] Jest owns each file's runtime, so its
// environment releases the fixtures that runtime created after the final hook.
const path = require("node:path");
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
    this.fixtureReleases = [];
    this.global.releaseTestFixture = (release) =>
      this.fixtureReleases.push(release);
    this.testEnds = testEnds();
    this.global.testEnds = {
      untilTestEnds: this.testEnds.untilTestEnds,
      atTestEnd: this.testEnds.atTestEnd,
    };
  }

  // [LAW:single-enforcer] Every running test starts and ends here, whatever
  // hooks a file declares and whichever of them failed. The test is named by
  // the async context jest runs it in, as a wait or release made inside it
  // names it.
  async handleTestEvent(event, state) {
    if (event.name !== "test_started" && event.name !== "test_done") return;
    const sandboxed = /** @type {typeof expect} */ (this.global.expect);
    const test = sandboxed.getState().currentConcurrentTestName?.();
    if (test === undefined)
      throw new Error(`jest named no test for ${event.name}`);
    if (event.name === "test_started") {
      this.testEnds.begin(test);
      return;
    }
    const failed = await this.testEnds.finish(
      test,
      event.test.timeout || state.testTimeout,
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
    // The file's waits stop and are named before its fixtures go.
    const left = await this.testEnds.close();
    const releases = await Promise.allSettled(
      this.fixtureReleases.map((release) => Promise.resolve().then(release)),
    );
    const failures = releases
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (left.length > 0)
      failures.unshift(new Error(`the file ended with:\n${left.join("\n")}`));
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
        failures.map((error) => error?.stack ?? String(error)).join("\n"),
      );
    }
  }
}

module.exports = FixtureEnvironment;
