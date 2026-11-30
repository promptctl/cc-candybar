import {
  gateFailures,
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

test.each([true, false])(
  "a Mac build that failed fails the gate (vouched: %s)",
  (vouched) => {
    expect(gateFailures(needs("failure"), vouched)).toEqual([
      `${MAC}: failure`,
    ]);
  },
);

describe("any other Mac build passes on a build vouched for", () => {
  test.each(NOT_FAILED)("a vouched build passes the gate (%s)", (result) => {
    expect(gateFailures(needs(result), true)).toEqual([]);
  });

  test.each(NOT_FAILED)(
    "with none vouched for, a %s build job fails the gate by name",
    (result) => {
      expect(gateFailures(needs(result), false)).toEqual([
        `${MAC}: ${result}, and no passed build vouched for the Mac apps saved under these sources`,
      ]);
    },
  );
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
      true,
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

test("a result GitHub never reports is refused", () => {
  expect(() =>
    parseNeeds(JSON.stringify({ [MAC]: { result: "neutral" } }), MAC),
  ).toThrow("has no known result: neutral");
});
