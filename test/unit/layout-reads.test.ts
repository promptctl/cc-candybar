import { LayoutReads } from "../../src/bar-window/layout-reads";
import { handTimers } from "../helpers/hand-timers";

// Reads that finish when the case says, each with the outcome it is given.
function rig() {
  const timers = handTimers();
  const finishes: Array<(ok: boolean) => void> = [];
  const failures: unknown[] = [];
  const state = { open: true };
  const reads = new LayoutReads(timers.clock, {
    read: () =>
      new Promise<void>((resolve, reject) =>
        finishes.push((ok) =>
          ok ? resolve() : reject(new Error("timed out")),
        ),
      ),
    failed: (error) => failures.push(error),
    open: () => state.open,
  });
  const finish = async (ok: boolean) => {
    finishes.at(-1)!(ok);
    await reads.settled();
  };
  return { timers, reads, finishes, failures, state, finish };
}

test("a failed read is told and read again, later each time it fails again, and a read that succeeds arms nothing", async () => {
  const { timers, reads, finishes, failures, finish } = rig();
  reads.wake();
  await finish(false);
  expect(failures).toEqual([new Error("timed out")]);
  const delays = [...timers.due()];
  for (let attempt = 0; attempt < 5; attempt++) {
    timers.fire();
    await finish(false);
    delays.push(...timers.due());
  }
  expect(delays).toEqual([5000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  timers.fire();
  await finish(true);
  expect(timers.due()).toEqual([]);
  // A failure after a success starts the delays over.
  reads.wake();
  await finish(false);
  expect(timers.due()).toEqual([5000]);
  expect(finishes).toHaveLength(8);
});

test("a wake during a read folds into one more read, and its outcome decides the retry", async () => {
  const { timers, reads, finishes, finish } = rig();
  reads.wake();
  reads.wake();
  reads.wake();
  expect(finishes).toHaveLength(1);
  finishes[0]!(true);
  await Promise.resolve();
  expect(finishes).toHaveLength(2);
  await finish(false);
  expect(finishes).toHaveLength(2);
  expect(timers.due()).toEqual([5000]);
});

test("a wake before the retry is due reads at once and replaces the retry", async () => {
  const { timers, reads, finishes, finish } = rig();
  reads.wake();
  await finish(false);
  reads.wake();
  expect(finishes).toHaveLength(2);
  expect(timers.due()).toEqual([]);
  await finish(false);
  // Still a failure in a row, so the replacement waits longer.
  expect(timers.due()).toEqual([10_000]);
});

test("a follower that closed reads no more and leaves no retry armed", async () => {
  const { timers, reads, finishes, state, finish } = rig();
  reads.wake();
  await finish(false);
  reads.close();
  expect(timers.due()).toEqual([]);
  state.open = false;
  reads.wake();
  expect(finishes).toHaveLength(1);
});

test("a read that succeeds after a failed one in the same run arms nothing", async () => {
  const { timers, reads, finishes, finish } = rig();
  reads.wake();
  reads.wake();
  finishes[0]!(false);
  await Promise.resolve();
  expect(finishes).toHaveLength(2);
  await finish(true);
  expect(timers.due()).toEqual([]);
});
