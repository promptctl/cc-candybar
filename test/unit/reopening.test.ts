// [LAW:verifiable-goals] A follower reopens its stream once per wait it is
// given, however many times it is told to: at most one reopening is pending.

import { reopening } from "../../src/daemon/frame-follow";
import { heldClock } from "../helpers/held-clock";

// The reopening a fired timer starts runs past one await.
const settled = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await Promise.resolve();
};

describe("a reopening", () => {
  test("told to reopen again before the first wait is over reopens once, after the later wait", async () => {
    const clock = heldClock(new Date(0));
    const opened: number[] = [];
    const reopen = reopening(clock, "follow", () => void opened.push(1));
    reopen.after(100);
    reopen.after(300);
    clock.advance(200);
    await settled();
    expect(opened).toEqual([]);
    clock.advance(200);
    await settled();
    expect(opened).toEqual([1]);
  });

  test("cancelled reopens nothing", async () => {
    const clock = heldClock(new Date(0));
    const opened: number[] = [];
    const reopen = reopening(clock, "follow", () => void opened.push(1));
    reopen.fault();
    reopen.cancel();
    clock.advance(60_000);
    await settled();
    expect(opened).toEqual([]);
  });
});
