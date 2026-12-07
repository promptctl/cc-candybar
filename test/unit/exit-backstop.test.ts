import {
  CLOSE_ALLOWANCE_MS,
  EXIT_ALLOWANCE_MS,
  endProcess,
} from "../../src/daemon/exit-backstop";
import { heldClock, type HeldClock } from "../helpers/held-clock";

// What ending the process did, in order. The kill and the exit are fakes, so
// the process goes on and a test can see what came after each.
function ending(clock: HeldClock) {
  const happened: string[] = [];
  return {
    happened,
    exit: () => happened.push("exit"),
    ending: {
      clock,
      said: (message: string) => happened.push(`said: ${message}`),
      kill: () => happened.push("kill"),
    },
  };
}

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
  await ended;
  expect(happened).toEqual(["exit"]);
  // Past where the close's backstop would have fired, inside the exit's.
  clock.advance(2);
  expect(happened).toEqual(["exit"]);
});

test("a close that never settles is killed at the end of its allowance, saying so first", () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  void endProcess(() => new Promise(() => {}), exit, end);
  clock.advance(CLOSE_ALLOWANCE_MS - 1);
  expect(happened).toEqual([]);
  clock.advance(1);
  expect(happened).toEqual([
    `said: the close did not end within ${CLOSE_ALLOWANCE_MS} ms, so the daemon kills itself`,
    "kill",
  ]);
});

test("an exit that does not end the process is killed at the end of the exit's allowance", async () => {
  const clock = heldClock(new Date(0));
  const { happened, exit, ending: end } = ending(clock);
  await endProcess(() => Promise.resolve(), exit, end);
  clock.advance(EXIT_ALLOWANCE_MS - 1);
  expect(happened).toEqual(["exit"]);
  clock.advance(1);
  expect(happened).toEqual([
    "exit",
    `said: the exit did not end within ${EXIT_ALLOWANCE_MS} ms, so the daemon kills itself`,
    "kill",
  ]);
});
