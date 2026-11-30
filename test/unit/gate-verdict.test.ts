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
  test("a check that stopped before its finding says so", () => {
    expect(parseMacApps("false", "")).toEqual({
      verified: false,
      finding: "their check stopped before it found anything; its step's log says why",
    });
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
  [{ result: "neutral" }, "neutral"],
  [null, "null"],
])("a job with no result GitHub reports is refused by name: %j", (need, shown) => {
  expect(() => parseNeeds(JSON.stringify({ [MAC]: need }), MAC)).toThrow(
    `gate: ${MAC} has no known result: ${shown}`,
  );
});
