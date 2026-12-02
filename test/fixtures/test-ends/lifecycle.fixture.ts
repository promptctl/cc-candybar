import { atTestEnd, untilTestEnds } from "../../helpers/test-end";

// Run by test/integration/test-ends.test.ts, which reads each verdict.
const order: string[] = [];

describe("a describe whose boot fails", () => {
  beforeAll(() => {
    throw new Error("the boot failed");
  });
  test("fails with its boot's error", () => {});
});

let setupStopped = false;
describe("a shared setup with no answer", () => {
  beforeAll(
    () =>
      untilTestEnds(
        (end) =>
          new Promise<never>((_, reject) => {
            end.addEventListener("abort", () => {
              setupStopped = true;
              reject(end.reason);
            });
          }),
        "the server to accept the setup connection",
      ),
    100,
  );
  test("names its missing condition", () => {});
});

let cleanupSawCancellation = false;
describe("an unanswered per-test setup", () => {
  let stopped = false;
  beforeEach(
    () =>
      untilTestEnds(
        (end) =>
          new Promise<never>((_, reject) => {
            end.addEventListener("abort", () => {
              stopped = true;
              reject(end.reason);
            });
          }),
        "the per-test daemon to start",
      ),
    100,
  );
  afterEach(() => {
    cleanupSawCancellation = stopped;
  });
  test("names the setup wait", () => {});
});

describe("a later describe", () => {
  let booted = "";
  beforeAll(async () => {
    booted = await untilTestEnds(async () => "booted", "the later boot");
  });
  test("still boots", () => {
    expect(booted).toBe("booted");
    expect(setupStopped).toBe(true);
    expect(cleanupSawCancellation).toBe(true);
  });
});

describe("a test's fixture", () => {
  afterEach(() => {
    order.push("the describe's afterEach");
  });
  test("registers its release", () => {
    order.length = 0;
    atTestEnd("the fixture", () => {
      order.push("the release");
    });
  });
  test("is released after every afterEach of its test", () => {
    expect(order).toEqual([
      "the describe's afterEach",
      "the root afterEach",
      "the release",
    ]);
  });
});

describe("a body its timeout cuts off", () => {
  test("fails its own test, naming its wait", async () => {
    await untilTestEnds(
      (ended) =>
        new Promise((_, reject) =>
          ended.addEventListener("abort", () => reject(ended.reason)),
        ),
      "the guardian",
    );
  }, 100);
  test("leaves the next test alone", () => {});
});

afterEach(() => {
  order.push("the root afterEach");
});
