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

const UNRUN = ["skipped", "cancelled", "abandoned"] as const;

describe("a Mac build that ran answers for itself", () => {
  test.each([true, false])(
    "one that passed passes the gate (build found: %s)",
    (found) => {
      expect(gateFailures(needs("success"), found)).toEqual([]);
    },
  );

  test.each([true, false])(
    "one that failed fails the gate (build found: %s)",
    (found) => {
      expect(gateFailures(needs("failure"), found)).toEqual([
        `${MAC}: failure`,
      ]);
    },
  );
});

describe("a Mac build that did not run defers to a passed build found", () => {
  test.each(UNRUN)("a found build passes the gate (%s)", (result) => {
    expect(gateFailures(needs(result), true)).toEqual([]);
  });

  test.each(UNRUN)(
    "with no build found, a %s build job fails the gate by name",
    (result) => {
      expect(gateFailures(needs(result), false)).toEqual([
        `${MAC}: ${result}, and no passed build of these sources was found`,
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
