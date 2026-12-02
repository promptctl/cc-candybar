import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import { testDir } from "../helpers/test-end";
import { RETRY_MS, untilWritten } from "../helpers/reload-signal";

// Past the round cadence, so the probe outlives the round that made it.
const LATE_MS = 2 * RETRY_MS;

const lateThrow = async (): Promise<boolean> => {
  await sleep(LATE_MS);
  throw new Error("late");
};

const fixture = () => ({
  path: path.join(testDir("watch-retry-"), "value"),
  text: "first",
  method: "replace" as const,
});

describe("a probe that outlives its round", () => {
  it("fails the wait with its late throw", async () => {
    let probes = 0;
    await expect(
      untilWritten(
        fixture(),
        () => {
          probes++;
          return lateThrow();
        },
        "heard",
      ),
    ).rejects.toThrow("late");
    expect(probes).toBe(1);
  });

  it("ends the wait with its late answer", async () => {
    let probes = 0;
    await untilWritten(
      fixture(),
      async () => {
        probes++;
        await sleep(LATE_MS);
        return true;
      },
      "heard",
    );
    expect(probes).toBe(1);
  });

  it("is asked again once it answers false", async () => {
    let probes = 0;
    await untilWritten(fixture(), async () => ++probes === 2, "heard");
    expect(probes).toBe(2);
  });

  it("does not hold a wait whose mutation threw", async () => {
    const write = fixture();
    const never = new Promise<boolean>(() => {});
    await expect(
      untilWritten(write, () => {
        fs.unlinkSync(write.path);
        fs.mkdirSync(write.path);
        return never;
      }, "heard"),
    ).rejects.toMatchObject({ code: "EISDIR" });
  });
});

it("publishes the original file and bytes again when a caller changes its batch", async () => {
  const write = fixture();
  const target = write.path;
  const batch = [write];
  let first: fs.Stats | undefined;
  await untilWritten(batch, () => {
    expect(fs.readFileSync(target, "utf8")).toBe("first");
    const now = fs.statSync(target);
    if (first) return now.ino !== first.ino;
    first = now;
    write.path += ".other";
    write.text = "different";
    batch.length = 0;
    return false;
  }, "a second atomic publish of the original bytes");
  expect(fs.existsSync(write.path)).toBe(false);
});

it("stops before another write when the owner ends during a pending probe", async () => {
  const write = fixture();
  const owner = new AbortController();
  const wait = jest.spyOn(testEnds, "untilTestEnds")
    .mockImplementation((_test, during) => during(owner.signal));
  try {
    const result = untilWritten(write, () => {
      fs.writeFileSync(write.path, "next owner");
      owner.abort(new Error("the test ended"));
      return new Promise<boolean>(() => {});
    }, "delivery");
    await expect(result).rejects.toThrow("the test ended");
    expect(fs.readFileSync(write.path, "utf8")).toBe("next owner");
  } finally {
    wait.mockRestore();
  }
});
