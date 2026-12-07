import {
  CLOSE_ALLOWANCE_MS,
  DEATH_LINE_WAIT_MS,
  endProcess,
} from "../../src/daemon/exit-backstop";
import { heldClock, type HeldClock } from "../helpers/held-clock";

// The real exit never returns, so the fake ends the run by throwing this.
const exited = new Error("exited");

// What ending the process did, in order. The kill is a fake, so the process
// goes on and a test can see what came after it. The log's lines land when
// the case says they do.
function ending(clock: HeldClock) {
  const happened: string[] = [];
  let land!: () => void;
  const landed = new Promise<void>((resolve) => {
    land = resolve;
  });
  return {
    happened,
    land,
    exit: (): never => {
      happened.push("exit");
      throw exited;
    },
    ending: {
      clock,
      log: {
        log: (level: string, message: string) =>
          happened.push(`${level}: ${message}`),
        drained: () => landed,
      },
      kill: () => happened.push("kill"),
    },
  };
}

const deathLine = `error: shutdown: the close did not end within ${CLOSE_ALLOWANCE_MS} ms, so the daemon kills itself`;

test("a close that takes nearly its whole allowance finishes and exits, and is not killed", async () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  const ended = endProcess(
    () =>
      new Promise<void>((closed) =>
        clock.after("slow close", CLOSE_ALLOWANCE_MS - 1, () => closed()),
      ),
    exit,
    end,
  );
  clock.advance(CLOSE_ALLOWANCE_MS - 1);
  await expect(ended).rejects.toBe(exited);
  expect(happened).toEqual(["exit"]);
});

test("a close that throws is said and exits at once, not at the backstop", async () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  await expect(
    endProcess(() => Promise.reject(new Error("store gone")), exit, end),
  ).rejects.toBe(exited);
  expect(happened).toEqual([
    expect.stringMatching(/^error: shutdown: the close threw: Error: store gone/),
    "exit",
  ]);
});

test("a close that never settles is killed once its line has landed", async () => {
  const clock = heldClock(new Date(0));
  const { happened, land, exit, ending: end } = ending(clock);
  void endProcess(() => new Promise(() => {}), exit, end);
  clock.advance(CLOSE_ALLOWANCE_MS - 1);
  expect(happened).toEqual([]);
  clock.advance(1);
  expect(happened).toEqual([deathLine]);
  land();
  await Promise.resolve();
  expect(happened).toEqual([deathLine, "kill"]);
  // The wait's end finds the kill done and does not kill again.
  clock.advance(DEATH_LINE_WAIT_MS);
  expect(happened).toEqual([deathLine, "kill"]);
});

test("a close that never settles is killed at the wait's end when its line does not land", () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  void endProcess(() => new Promise(() => {}), exit, end);
  clock.advance(CLOSE_ALLOWANCE_MS + DEATH_LINE_WAIT_MS - 1);
  expect(happened).toEqual([deathLine]);
  clock.advance(1);
  expect(happened).toEqual([deathLine, "kill"]);
});
