import { spawnSync } from "node:child_process";
import { join } from "node:path";

// One real Jest worker runs the fixture files, so what a test's end does is
// read from jest's own verdicts, whatever hooks the file declared or failed.
interface FileResult {
  name: string;
  status: string;
  message: string;
  assertionResults: Array<{
    fullName: string;
    status: string;
    failureMessages: string[];
  }>;
}

const results = (() => {
  const root = join(__dirname, "../..");
  const run = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/jest/bin/jest.js"),
      "--config",
      "jest.worker.config.js",
      "--runInBand",
      "--json",
      "--testMatch",
      "**/fixtures/test-ends/*.fixture.ts",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (run.error) throw run.error;
  return (JSON.parse(run.stdout) as { testResults: FileResult[] }).testResults;
})();

const file = (name: string) =>
  results.find((result) => result.name.endsWith(`/${name}.fixture.ts`))!;
const verdicts = (name: string) =>
  Object.fromEntries(
    file(name).assertionResults.map((test) => [
      test.fullName,
      { status: test.status, failure: test.failureMessages.join("\n") },
    ]),
  );

test("a failed boot fails only its own describe, a test's fixture is released after every afterEach of its test, and a body its timeout cut off fails only its own test, by name", () => {
  expect(verdicts("lifecycle")).toEqual({
    "a describe whose boot fails fails with its boot's error": {
      status: "failed",
      failure: expect.stringContaining("the boot failed"),
    },
    "a shared setup with no answer names its missing condition": {
      status: "failed",
      failure: expect.stringContaining('the server to accept the setup connection: still waiting when the beforeAll hook'),
    },
    "an unanswered per-test setup names the setup wait": {
      status: "failed",
      failure: expect.stringContaining("the per-test daemon to start: still waiting when the beforeEach hook"),
    },
    "a later describe still boots": { status: "passed", failure: "" },
    "a test's fixture registers its release": { status: "passed", failure: "" },
    "a test's fixture is released after every afterEach of its test": {
      status: "passed",
      failure: "",
    },
    "a body its timeout cuts off fails its own test, naming its wait": {
      status: "failed",
      failure: expect.stringContaining(
        'the guardian: still waiting when the test "a body its timeout cuts off fails its own test, naming its wait" ended',
      ),
    },
    "a body its timeout cuts off leaves the next test alone": {
      status: "passed",
      failure: "",
    },
  });
});

// A failed teardown leaves jest no verdict per test, so the file's own says it.
test("what a cut-off body registers once its test has ended is named against that test, not the one running", () => {
  expect(file("late")).toMatchObject({
    status: "failed",
    message: expect.stringContaining(
      'the release of the late server registered after the test "a body its timeout cuts off" ended',
    ),
  });
});
