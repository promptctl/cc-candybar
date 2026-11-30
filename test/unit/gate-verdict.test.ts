import {
  gateFailures,
  parseNeeds,
  type JobResult,
} from "../../scripts/lib/gate-verdict";

const MAC = "build-url-handler";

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

describe("the Mac apps pass by their saved build alone", () => {
  test.each(["success", "skipped", "cancelled", "failure"] as const)(
    "a saved build passes the gate whatever the build job's own result (%s)",
    (result) => {
      expect(gateFailures(needs(result), true)).toEqual([]);
    },
  );

  test.each([
    [
      "failure",
      `${MAC}: failure, and no passed build of these sources is saved`,
    ],
    [
      "cancelled",
      `${MAC}: cancelled, and no passed build of these sources is saved`,
    ],
    [
      "skipped",
      `${MAC}: skipped, and no passed build of these sources is saved`,
    ],
    [
      "success",
      `${MAC}: success, but its build of these sources was not saved`,
    ],
  ] as const)(
    "with no saved build, a %s build job fails the gate by name",
    (result, line) => {
      expect(gateFailures(needs(result), false)).toEqual([line]);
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
      }),
      true,
    ),
  ).toEqual(["test-unit: skipped", "mac-apps-key: failure"]);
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
