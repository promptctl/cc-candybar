import { atTestEnd, untilTestEnds } from "../../helpers/test-end";

// Run by test/integration/test-ends.test.ts, which reads the file's verdict.
// The next test lets the cut-off body go on, so its registration comes while
// another test runs.
const nextRuns = Promise.withResolvers<void>();

test("a body its timeout cuts off", async () => {
  try {
    await untilTestEnds(
      (ended) =>
        new Promise((_, reject) =>
          ended.addEventListener("abort", () => reject(ended.reason)),
        ),
      "the guardian",
    );
  } finally {
    await nextRuns.promise;
    atTestEnd("the late server", () => {});
  }
}, 100);

test("the next test", () => {
  nextRuns.resolve();
});
