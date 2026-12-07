import { CLOSE_ALLOWANCE_MS, endProcess } from "../../src/daemon/exit-backstop";
import { heldClock, type HeldClock } from "../helpers/held-clock";

// The real exit never returns, so the fake ends the run by throwing this.
const exited = new Error("exited");

// What ending the process did, in order. The kill is a fake, so the process
// goes on and a test can see what came after it.
function ending(clock: HeldClock) {
  const happened: string[] = [];
  return {
    happened,
    exit: (clean: boolean): never => {
      happened.push(`exit ${clean ? "clean" : "failed"}`);
      throw exited;
    },
    ending: {
      clock,
      log: {
        log: (level: string, message: string) =>
          happened.push(`${level}: ${message}`),
        writeNow: () => happened.push("written"),
      },
      kill: () => happened.push("kill"),
    },
  };
}

test("a close that takes nearly its whole allowance finishes and exits, and is not killed", async () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  const ended = endProcess(
    () =>
      new Promise<boolean>((closed) =>
        clock.after("slow close", CLOSE_ALLOWANCE_MS - 1, () => closed(true)),
      ),
    exit,
    end,
  );
  clock.advance(CLOSE_ALLOWANCE_MS - 1);
  await expect(ended).rejects.toBe(exited);
  expect(happened).toEqual(["exit clean"]);
});

test("a close with a failed step exits as failed", async () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  await expect(
    endProcess(() => Promise.resolve(false), exit, end),
  ).rejects.toBe(exited);
  expect(happened).toEqual(["exit failed"]);
});

test("a close that throws is said and exits as failed at once, not at the backstop", async () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  await expect(
    endProcess(() => Promise.reject(new Error("store gone")), exit, end),
  ).rejects.toBe(exited);
  expect(happened).toEqual([
    expect.stringMatching(/^error: shutdown: the close threw: Error: store gone/),
    "exit failed",
  ]);
});

test("a close that never settles is killed at the end of its allowance, its line written first", () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  void endProcess(() => new Promise(() => {}), exit, end);
  clock.advance(CLOSE_ALLOWANCE_MS - 1);
  expect(happened).toEqual([]);
  clock.advance(1);
  expect(happened).toEqual([
    `error: shutdown: the close did not end within ${CLOSE_ALLOWANCE_MS} ms, so the daemon kills itself`,
    "written",
    "kill",
  ]);
});

test("the kill runs when the death line's write throws", () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  void endProcess(() => new Promise(() => {}), exit, {
    ...end,
    log: {
      ...end.log,
      writeNow: () => {
        throw new Error("disk gone");
      },
    },
  });
  // The write's throw stays the clock's to report, and the kill ran first.
  expect(() => clock.advance(CLOSE_ALLOWANCE_MS)).toThrow("close backstop threw");
  expect(happened.at(-1)).toBe("kill");
});
