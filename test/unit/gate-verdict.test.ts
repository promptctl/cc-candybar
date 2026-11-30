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

const UNFAILED = ["success", "skipped", "cancelled", "abandoned"] as const;

describe("the Mac apps pass by a passed build of their sources", () => {
  test.each(UNFAILED)(
    "a found build passes the gate when the build job did not fail (%s)",
    (result) => {
      expect(gateFailures(needs(result), true)).toEqual([]);
    },
  );

  test.each(UNFAILED)(
    "with no build found, a %s build job fails the gate by name",
    (result) => {
      expect(gateFailures(needs(result), false)).toEqual([
        `${MAC}: ${result}, and no passed build of these sources was found`,
      ]);
    },
  );

  test.each([true, false])(
    "a build job that ran and failed fails the gate (build found: %s)",
    (found) => {
      expect(gateFailures(needs("failure"), found)).toEqual([
        `${MAC}: failure`,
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
