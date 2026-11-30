import { testEnds } from "./helpers/test-end";

// Each case drives its own owner of test ends, so what one test's end does is
// read here, with no tmux and no runner hook in between.

test("a test's releases run newest first, and a failed one is named while the rest still run", async () => {
  const ends = testEnds();
  await ends.begin("the body");
  const order: string[] = [];
  ends.atTestEnd("the server", () => {
    order.push("the server");
  });
  ends.atTestEnd("the peer", () => {
    throw new Error("no server running");
  });
  ends.atTestEnd("the client", () => {
    order.push("the client");
  });
  await expect(ends.finish()).rejects.toThrow(
    'the test "the body" ended with:\nreleasing the peer failed: Error: no server running',
  );
  expect(order).toEqual(["the client", "the server"]);
});

test("a test's end stops its waits by name before any release runs", async () => {
  const ends = testEnds();
  await ends.begin("the body");
  const order: string[] = [];
  const waiting = ends.untilTestEnds(
    (ended) =>
      new Promise<never>((_, reject) =>
        ended.addEventListener("abort", () => {
          order.push("the wait stopped");
          reject(ended.reason);
        }),
      ),
    "the server's answer",
  );
  const stopped =
    'the server\'s answer: still waiting when the test "the body" ended';
  const failed = expect(waiting).rejects.toThrow(stopped);
  ends.atTestEnd("the server", () => {
    order.push("the server released");
  });
  await expect(ends.finish()).rejects.toThrow(
    'the test "the body" ended with:\n' + stopped,
  );
  await failed;
  expect(order).toEqual(["the wait stopped", "the server released"]);
});

test("a wait inside a release ends at its answer, not at its test's end", async () => {
  const ends = testEnds();
  await ends.begin("the body");
  let probes = 0;
  ends.atTestEnd("the server", () =>
    ends.eventually(() => ++probes === 2, "the hooks to retire"),
  );
  await expect(ends.finish()).resolves.toBeUndefined();
  expect(probes).toBe(2);
});

test("what registers outside a test is released when the file ends, not when a test does", async () => {
  const ends = testEnds();
  const order: string[] = [];
  ends.atTestEnd("the file's server", () => {
    order.push("the file's server");
  });
  await ends.begin("the first");
  ends.atTestEnd("the first's server", () => {
    order.push("the first's server");
  });
  await ends.finish();
  expect(order).toEqual(["the first's server"]);
  await ends.close();
  expect(order).toEqual(["the first's server", "the file's server"]);
});

test("a teardown still running when the next test begins is stopped by name, and its release's cleanup still runs", async () => {
  const ends = testEnds();
  await ends.begin("the first");
  const releasing = Promise.withResolvers<void>();
  let cleaned = false;
  ends.atTestEnd("the server", async () => {
    try {
      await ends.eventually(() => {
        releasing.resolve();
        return false;
      }, "the hooks to retire");
    } finally {
      cleaned = true;
    }
  });
  // A finish its hook's timeout cut off: still running when the next begins.
  const cutOff = expect(ends.finish()).rejects.toThrow(
    "releasing the server failed",
  );
  await releasing.promise;
  const began = ends.begin("the second");
  await expect(began).rejects.toThrow(
    'the test "the second" began by stopping an earlier end:\n' +
      'the teardown of the test "the first" was still running\n' +
      'the hooks to retire: still waiting when the teardown of the test "the first" ended',
  );
  await cutOff;
  expect(cleaned).toBe(true);
});
