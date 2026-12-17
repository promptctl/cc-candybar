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

// A log a case writes by hand. Its mark is how many lines it holds, and it
// keeps the mark each read was asked from.
function handLog() {
  const lines: string[] = [];
  const reads: number[] = [];
  return {
    lines,
    reads,
    mark: () => lines.length,
    since: (mark: number) => {
      reads.push(mark);
      return lines.slice(mark);
    },
  };
}

test("a failing test quotes the file's log from where it stood as that test began, read before its releases run, and a passing test reads no log", async () => {
  const ends = testEnds();
  const log = handLog();
  log.lines.push("the boot");
  ends.quotedInFailure(undefined, "the daemon's log", log);
  const quoted: string[] = [];
  const quote = (text: string) => quoted.push(text);

  await ends.begin("passes", 5_000);
  log.lines.push("a warning while the first ran");
  expect(await ends.finish("passes", 5_000, false, quote)).toEqual([]);
  expect(log.reads).toEqual([]);

  await ends.begin("fails", 5_000);
  log.lines.push("a warning while the second ran", "    at its stack");
  ends.atTestEnd("fails", "the daemon's directory", () => {
    log.lines.length = 0;
  });
  expect(await ends.finish("fails", 5_000, true, quote)).toEqual([]);
  expect(quoted).toEqual([
    'the daemon\'s log while the test "fails" ran:\na warning while the second ran\n    at its stack',
  ]);

  // A log with no line since the test began adds nothing to its failure.
  await ends.begin("fails with nothing logged", 5_000);
  expect(
    await ends.finish("fails with nothing logged", 5_000, true, quote),
  ).toEqual([]);
  expect(quoted).toHaveLength(1);
});

test("a test has begun once the file's logs are marked for it", async () => {
  const ends = testEnds();
  const landed = Promise.withResolvers<number>();
  ends.quotedInFailure(undefined, "the log", {
    mark: () => landed.promise,
    since: (mark: number) => [`read from ${mark}`],
  });
  let begun = false;
  const beginning = ends.begin("t", 5_000).then(() => {
    begun = true;
  });
  await new Promise(setImmediate);
  expect(begun).toBe(false);
  landed.resolve(3);
  await beginning;
  const quoted: string[] = [];
  expect(
    await ends.finish("t", 5_000, true, (text) => quoted.push(text)),
  ).toEqual([]);
  expect(quoted).toEqual(['the log while the test "t" ran:\nread from 3']);
});

test("a log a test registers is quoted from where it stood then, and by that test alone", async () => {
  const ends = testEnds();
  await ends.begin("a");
  await ends.begin("b");
  const log = handLog();
  log.lines.push("before it registered");
  ends.quotedInFailure("a", "a's log", log);
  log.lines.push("after it registered");
  const quoted: string[] = [];
  const quote = (text: string) => quoted.push(text);
  expect(await ends.finish("b", 5_000, true, quote)).toEqual([]);
  expect(quoted).toEqual([]);
  expect(await ends.finish("a", 5_000, true, quote)).toEqual([]);
  expect(quoted).toEqual([
    'a\'s log while the test "a" ran:\nafter it registered',
  ]);
});

test("a log registered outside every test while one runs is quoted by that test from where it stood then, and by a later test from its own start", async () => {
  const ends = testEnds();
  const log = handLog();
  await ends.begin("running");
  log.lines.push("before it registered");
  ends.quotedInFailure(undefined, "the log", log);
  log.lines.push("while the first ran");
  const quoted: string[] = [];
  const quote = (text: string) => quoted.push(text);
  expect(await ends.finish("running", 5_000, true, quote)).toEqual([]);
  await ends.begin("later", 5_000);
  log.lines.push("while the second ran");
  expect(await ends.finish("later", 5_000, true, quote)).toEqual([]);
  expect(quoted).toEqual([
    'the log while the test "running" ran:\nwhile the first ran',
    'the log while the test "later" ran:\nwhile the second ran',
  ]);
});

test("a test whose end stops a wait of its still open quotes its logs, though it had no error as its end began", async () => {
  const ends = testEnds();
  await ends.begin("t");
  const log = handLog();
  ends.quotedInFailure("t", "the log", log);
  log.lines.push("the read that never answered");
  const waiting = ends.untilTestEnds("t", stopped, name("the frame"));
  const why = 'the frame: still waiting when the test "t" ended';
  const failed = expect(waiting).rejects.toThrow(why);
  const quoted: string[] = [];
  expect(
    await ends.finish("t", 5_000, false, (text) => quoted.push(text)),
  ).toEqual([why]);
  await failed;
  expect(quoted).toEqual([
    'the log while the test "t" ran:\nthe read that never answered',
  ]);
});

// Two daemons of one test can write one log: a bar's restart over the same
// state. Each registers the log, and waits for its own lines to land.
test("two logs under one name are quoted once, from where the first stood, each asked in turn so the last has read what both wrote", async () => {
  const ends = testEnds();
  await ends.begin("t");
  const file = ["an earlier test's line"];
  ends.quotedInFailure("t", "the log", {
    mark: () => file.length,
    since: (mark: number) => file.slice(mark),
  });
  file.push("the first daemon's line");
  // A line of the second daemon's is on its way to the file until its own
  // log is asked, as a write is until its log has drained.
  ends.quotedInFailure("t", "the log", {
    mark: () => file.length,
    since: (mark: number) => {
      file.push("the second daemon's line");
      return file.slice(mark);
    },
  });
  const quoted: string[] = [];
  expect(
    await ends.finish("t", 5_000, true, (text) => quoted.push(text)),
  ).toEqual([]);
  expect(quoted).toEqual([
    'the log while the test "t" ran:\nthe first daemon\'s line\nthe second daemon\'s line',
  ]);
});

test("a log that cannot be marked, or cannot be read, is named by the end of a test that fails, and a passing test hears of neither", async () => {
  const ends = testEnds();
  ends.quotedInFailure(undefined, "the unmarked log", {
    mark: () => {
      throw new Error("no such log");
    },
    since: () => [],
  });
  ends.quotedInFailure(undefined, "the unread log", {
    mark: () => 0,
    since: () => Promise.reject(new Error("the log is locked")),
  });
  const quoted: string[] = [];
  const quote = (text: string) => quoted.push(text);
  await ends.begin("passes", 5_000);
  expect(await ends.finish("passes", 5_000, false, quote)).toEqual([]);
  await ends.begin("fails", 5_000);
  expect(await ends.finish("fails", 5_000, true, quote)).toEqual([
    "reading the unmarked log failed: Error: no such log",
    "reading the unread log failed: Error: the log is locked",
  ]);
  expect(quoted).toEqual([]);
});

// Jest awaits a test's start with no timeout, so the marks taken there have a
// bound of their own: the test's timeout, here 1 ms.
test("a log whose mark is not taken by its test's timeout holds no test's start, and the end of a test that fails names it", async () => {
  const ends = testEnds();
  ends.quotedInFailure(undefined, "the stalled log", {
    mark: () => new Promise(() => {}),
    since: () => ["a line read from no mark"],
  });
  const quoted: string[] = [];
  const quote = (text: string) => quoted.push(text);
  await ends.begin("passes", 1);
  expect(await ends.finish("passes", 5_000, false, quote)).toEqual([]);
  await ends.begin("fails", 1);
  expect(await ends.finish("fails", 5_000, true, quote)).toEqual([
    'reading the stalled log failed: Error: its mark was still being taken 1ms after the test "fails" began',
  ]);
  expect(quoted).toEqual([]);
});

test("a log registered after its test ended is quoted by no test, and the file's end names it", async () => {
  const ends = testEnds();
  ends.begin("t");
  expect(await ends.finish("t", 5_000)).toEqual([]);
  const log = handLog();
  ends.quotedInFailure("t", "the late daemon's log", log);
  log.lines.push("a line no failure is left to quote");
  ends.begin("the next test");
  const quoted: string[] = [];
  expect(
    await ends.finish("the next test", 5_000, true, (text) =>
      quoted.push(text),
    ),
  ).toEqual([]);
  expect(quoted).toEqual([]);
  expect(log.reads).toEqual([]);
  expect(await ends.close(5_000)).toEqual([
    'the quote of the late daemon\'s log registered after the test "t" ended',
  ]);
});
