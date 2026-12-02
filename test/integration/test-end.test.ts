import { testEnds } from "../helpers/test-ends.cjs";

// Each case drives its own owner of test ends, as the environment does from
// jest's test events, so what one test's end does is read here directly.

// A wait that ends only when its scope stops it, as a node API given a
// stopped signal ends at once.
const stopped = (ended: AbortSignal) =>
  new Promise<never>((_, reject) => {
    if (ended.aborted) reject(ended.reason);
    ended.addEventListener("abort", () => reject(ended.reason));
  });
const name = (what: string) => () => what;

test("a test's releases run newest first, and a failed one is named while the rest still run", async () => {
  const ends = testEnds();
  ends.begin("t");
  const order: string[] = [];
  ends.atTestEnd("t", "the server", () => order.push("the server"));
  ends.atTestEnd("t", "the peer", () => {
    throw new Error("no server running");
  });
  ends.atTestEnd("t", "the client", () => order.push("the client"));
  expect(await ends.finish("t", 5_000)).toEqual([
    "releasing the peer failed: Error: no server running",
  ]);
  expect(order).toEqual(["the client", "the server"]);
});

test("a test's end stops its waits by name before any release runs", async () => {
  const ends = testEnds();
  ends.begin("t");
  const order: string[] = [];
  const waiting = ends.untilTestEnds(
    "t",
    (ended: AbortSignal) => {
      ended.addEventListener("abort", () => order.push("the wait stopped"));
      return stopped(ended);
    },
    name("the server's answer"),
  );
  const why = 'the server\'s answer: still waiting when the test "t" ended';
  const failed = expect(waiting).rejects.toThrow(why);
  ends.atTestEnd("t", "the server", () => order.push("the server released"));
  expect(await ends.finish("t", 5_000)).toEqual([why]);
  await failed;
  expect(order).toEqual(["the wait stopped", "the server released"]);
});

test("a wait inside a release ends at its answer, not at its test's end", async () => {
  const ends = testEnds();
  ends.begin("t");
  const answer = Promise.withResolvers<string>();
  let heard = "";
  ends.atTestEnd("t", "the server", async () => {
    const waiting = ends.untilTestEnds(
      "t",
      () => answer.promise,
      name("the hooks to retire"),
    );
    answer.resolve("retired");
    heard = await waiting;
  });
  expect(await ends.finish("t", 5_000)).toEqual([]);
  expect(heard).toBe("retired");
});

test("a wait inside a release that never answers ends at the test's timeout, by name", async () => {
  const ends = testEnds();
  ends.begin("t");
  ends.atTestEnd("t", "the server", () =>
    ends.untilTestEnds("t", stopped, name("the hooks to retire")),
  );
  expect(await ends.finish("t", 1)).toEqual([
    'releasing the server failed: Error: the hooks to retire: still waiting when the teardown of the test "t" ran past its 1ms',
  ]);
});

test("a release that never settles is named when its test's timeout passes, and the releases before it still run", async () => {
  const ends = testEnds();
  ends.begin("t");
  const order: string[] = [];
  ends.atTestEnd("t", "the server", () => order.push("the server"));
  ends.atTestEnd("t", "the socket", () => new Promise(() => {}));
  expect(await ends.finish("t", 1)).toEqual([
    'releasing the socket: still running when the teardown of the test "t" ran past its 1ms',
  ]);
  expect(order).toEqual(["the server"]);
});

test("a wait that ignores its stop is named when its test's timeout passes", async () => {
  const ends = testEnds();
  ends.begin("t");
  void ends.untilTestEnds(
    "t",
    () => new Promise(() => {}),
    name("the child to close"),
  );
  expect(await ends.finish("t", 1)).toEqual([
    'the child to close: still running when the teardown of the test "t" ran past its 1ms',
  ]);
});

test("a test's end leaves another running test's waits alone", async () => {
  const ends = testEnds();
  ends.begin("a");
  ends.begin("b");
  const answer = Promise.withResolvers<string>();
  const waiting = ends.untilTestEnds(
    "b",
    () => answer.promise,
    name("b's answer"),
  );
  expect(await ends.finish("a", 5_000)).toEqual([]);
  answer.resolve("answered");
  await expect(waiting).resolves.toBe("answered");
  expect(await ends.finish("b", 5_000)).toEqual([]);
});

test("a wait made outside every test is the file's, and the file's end stops it by name", async () => {
  const ends = testEnds();
  const waiting = ends.untilTestEnds(
    undefined,
    stopped,
    name("the isolated daemon to start"),
  );
  ends.begin("t");
  expect(await ends.finish("t", 5_000)).toEqual([]);
  const why = "the isolated daemon to start: still waiting when the file ended";
  const failed = expect(waiting).rejects.toThrow(why);
  expect(await ends.close(5_000)).toEqual([why]);
  await failed;
});

test("the file's fixtures are released at its end, newest first, within the file's timeout", async () => {
  const ends = testEnds();
  const order: string[] = [];
  ends.atFileEnd("the launchers", async () => {
    order.push("the launchers");
  });
  ends.atFileEnd("the refusing fixture", async () => {
    throw new Error("fixture release refused");
  });
  ends.atFileEnd("the feed", () => new Promise(() => {}));
  expect(await ends.close(1)).toEqual([
    "releasing the feed: still running when the teardown of the file ran past its 1ms",
    "releasing the refusing fixture failed: Error: fixture release refused",
  ]);
  expect(order).toEqual(["the launchers"]);
});

test("a fixture made outside every test is the file's, released at the file's end and not a test's", async () => {
  const ends = testEnds();
  const order: string[] = [];
  ends.atTestEnd(undefined, "the booted daemon", () =>
    order.push("the booted daemon"),
  );
  ends.begin("t");
  expect(await ends.finish("t", 5_000)).toEqual([]);
  expect(order).toEqual([]);
  expect(await ends.close(5_000)).toEqual([]);
  expect(order).toEqual(["the booted daemon"]);
});

test("a release registered while its test's releases run runs at once, and its test's end names it", async () => {
  const ends = testEnds();
  ends.begin("t");
  let released = false;
  ends.atTestEnd("t", "the server", () =>
    ends.atTestEnd("t", "a second server", () => {
      released = true;
    }),
  );
  expect(await ends.finish("t", 5_000)).toEqual([
    'a second server registered a release while the teardown of the test "t" ran',
  ]);
  expect(released).toBe(true);
});

test("what a test's body registers after its test ended stops or runs at once, and the file's end names each", async () => {
  const ends = testEnds();
  ends.begin("t");
  expect(await ends.finish("t", 5_000)).toEqual([]);
  const waiting = ends.untilTestEnds("t", stopped, name("the guardian"));
  await expect(waiting).rejects.toThrow(
    'the guardian: still waiting when the test "t" ended',
  );
  let released = false;
  ends.atTestEnd("t", "the server", () => {
    released = true;
  });
  expect(await ends.close(5_000)).toEqual([
    'the guardian registered after the test "t" ended',
    'the release of the server registered after the test "t" ended',
  ]);
  expect(released).toBe(true);
});
