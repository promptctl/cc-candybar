import {
  gateFailures,
  parseMacApps,
  parseNeeds,
  type JobResult,
} from "../../scripts/lib/gate-verdict";

const MAC = "build-url-handler";

// Each job as `toJSON(needs)` spells it.
const needs = (
  mac: JobResult,
  others: Record<string, JobResult> = { checks: "success" },
) =>
  parseNeeds(
    JSON.stringify(
      Object.fromEntries(
        Object.entries({ ...others, [MAC]: mac }).map(([job, result]) => [
          job,
          { result, outputs: {} },
        ]),
      ),
    ),
    MAC,
  );

const NOT_FAILED = ["success", "skipped", "cancelled", "abandoned"] as const;
const ATTESTED = parseMacApps("true", "attested by run 1 at refs/heads/main");
const MISSING = parseMacApps("false", "nothing saved under k: build/app is missing");

test.each([ATTESTED, MISSING])(
  "a Mac build that failed fails the gate whatever the Mac apps handed on",
  (macApps) => {
    expect(gateFailures(needs("failure"), macApps)).toEqual([
      `${MAC}: failure`,
    ]);
  },
);

describe("any other Mac build passes on Mac apps a passed build attested", () => {
  test.each(NOT_FAILED)("attested Mac apps pass the gate (%s)", (result) => {
    expect(gateFailures(needs(result), ATTESTED)).toEqual([]);
  });

  test.each(NOT_FAILED)(
    "unattested Mac apps fail the gate by what their check found, the build %s",
    (result) => {
      expect(gateFailures(needs(result), MISSING)).toEqual([
        "Mac apps: nothing saved under k: build/app is missing",
      ]);
    },
  );
});

describe("the Mac apps' check, as the workflow hands it over", () => {
  test.each(["true", "false"])("a check that wrote no finding is refused (%s)", (outcome) => {
    expect(() => parseMacApps(outcome, "")).toThrow("the Mac apps' check wrote no finding");
  });

  test("an outcome that is neither true nor false is refused", () => {
    expect(() => parseMacApps("", "attested")).toThrow(
      "the Mac apps' check has no outcome",
    );
  });
});

test("every other job must succeed, and a skip is not a success", () => {
  expect(
    gateFailures(
      needs("success", {
        checks: "success",
        "test-unit": "skipped",
        "mac-apps-key": "failure",
        "test-worker": "abandoned",
      }),
      ATTESTED,
    ),
  ).toEqual([
    "test-unit: skipped",
    "mac-apps-key: failure",
    "test-worker: abandoned",
  ]);
});

test("a gate that does not wait on the Mac apps' build is refused", () => {
  expect(() =>
    parseNeeds(JSON.stringify({ checks: { result: "success" } }), MAC),
  ).toThrow(`the gate does not wait on ${MAC}`);
});

test.each([
  [{ result: "neutral" }, `${MAC}.result`],
  [null, MAC],
  ["success", MAC],
])("a job with no result GitHub reports is refused by where: %j", (need, at) => {
  expect(() => parseNeeds(JSON.stringify({ [MAC]: need }), MAC)).toThrow(
    `gate: no result GitHub reports at ${at}:`,
  );
});

test("needs that are not a map of jobs are refused", () => {
  expect(() => parseNeeds("[]", MAC)).toThrow("gate: no result GitHub reports at needs:");
});
