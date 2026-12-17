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

// One case's verdict, for a case several facts are read from.
const verdict = (name: string, test: string) => {
  const found = verdicts(name)[test];
  if (found === undefined)
    throw new Error(`${name}.fixture.ts reported no case "${test}"`);
  return found;
};

// The cases of test/fixtures/test-ends/daemon.fixture.ts read their daemon's
// log nowhere, so what a failure says of it was added for them.
test("a failing case says what its daemon logged at warn or above while it ran, by the log's path, and a passing one is left as it was", () => {
  const failed = verdict(
    "daemon",
    "a daemon its cases share a case that fails after its daemon's read failed",
  );
  expect(failed.status).toBe("failed");
  // Its own assertion, the daemon's line for the read that failed, the log
  // that line is in, and no line the daemon logged at info.
  expect(failed.failure).toContain('Expected substring: "b:main"');
  expect(failed.failure).toMatch(
    /\[warn\] git refresh \S+failed-read asked=first .* outcome=failed/,
  );
  expect(failed.failure).toMatch(/\/daemon\.log\b/);
  expect(failed.failure).not.toContain("[info]");

  expect(
    verdict(
      "daemon",
      "a daemon its cases share a case that passes after its daemon's read failed",
    ),
  ).toEqual({ status: "passed", failure: "" });

  // The daemon is the one the two cases above drew on, and their failed reads
  // are in its log: this case's failure holds its own assertion and no line.
  const later = verdict(
    "daemon",
    "a daemon its cases share a case that fails after an earlier case's read failed, its own daemon work logging nothing at warn",
  );
  expect(later.status).toBe("failed");
  expect(later.failure).toContain('Expected substring: "b:elsewhere"');
  expect(later.failure).not.toContain("[warn]");
  expect(later.failure).not.toContain("daemon.log");
});

test("a log two daemons of one case wrote is said once, each message at warn or above whole and none at info", () => {
  const { status, failure } = verdict(
    "daemon",
    "a case that fails with two daemons of its own writing one log",
  );
  expect(status).toBe("failed");
  expect(failure).toContain("the case's own failure");
  // Both daemons' lines under the one log's path, in the order they were
  // logged: the error with the line under it, then the warning.
  expect(failure.match(/logged at warn or above to \S+\/daemon\.log /g)).toHaveLength(1);
  expect(failure).toMatch(
    /\[error\] the first daemon's error\n\s+at the frame that threw\n.*\[warn\] the second daemon's warning/,
  );
  expect(failure).not.toContain("[info]");
  expect(failure).not.toContain("note");
  expect(failure).not.toContain("and a line under it");
});

// The log's reader answers no lines for a file that is not there, so a log
// that went with its directory would read as a daemon that logged nothing.
test("a case whose daemon's directory is gone when its end reads the log is told so, by the directory's name", () => {
  const { status, failure } = verdict(
    "daemon",
    "a case that removes its daemon's directory and then fails",
  );
  expect(status).toBe("failed");
  expect(failure).toContain("the case's own failure");
  expect(failure).toMatch(
    /reading what the daemon logged at warn or above to (\S+)\/daemon\.log failed: Error: \1 no longer exists, so what the daemon logged is not known/,
  );
  expect(failure).not.toContain("a warning that goes with the directory");
});

// Most cases that draw on a bar stop it themselves, and a bar's directories
// hold its daemon's log. They go at the end of the case that stopped the bar,
// so that end still reads the log, and they are gone by the next case.
test("a case that stops its bar and then fails says what the bar's daemon logged, and the bar's directories are gone by the next case", () => {
  const { status, failure } = verdict(
    "daemon",
    "a bar its case stops a case that stops its bar and then fails",
  );
  expect(status).toBe("failed");
  expect(failure).toContain('Expected substring: "the-branch"');
  // The read the case scripted to fail, in the daemon's own line for it.
  expect(failure).toMatch(
    /\[warn\] git refresh \S+ [^\n]*outcome=failed reason="git status [^\n]*fatal: the status read this case fails"/,
  );
  expect(
    verdict(
      "daemon",
      "a bar its case stops a later case finds that bar's directories gone",
    ),
  ).toEqual({ status: "passed", failure: "" });
});

// The case's own timeout cuts its render off wherever the runner has got to:
// before the first ask is answered, or many asks in. Either way the render is
// stopped by its test's end, and says so in the render helper's words.
test("a held bar's render that never settles is stopped at its test's end, named as a wait is, with the render helper's message", () => {
  const { status, failure } = verdict(
    "daemon",
    "a held bar whose value stays pending a render that never settles fails at its test's end",
  );
  expect(status).toBe("failed");
  expect(failure).toMatch(
    /the bar's render for \S+: still waiting when the test "[^"]+" ended: stopped by its caller's end; what the daemon logged across its asks:/,
  );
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
