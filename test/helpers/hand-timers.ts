import type { Monotonic } from "../../src/time";
import { handClock } from "./hand-clock";

// One-shot timers a case fires by hand, over a clock built as the process's is.
// Each records the delay it was armed with, so a case reads the schedule, and
// time moves only as a case fires timers or passes time.
export function handTimers() {
  let now = 0;
  let order = 0;
  const armed: Array<{
    ms: number;
    at: number;
    order: number;
    fire: () => void;
    live: boolean;
  }> = [];
  const due = () =>
    armed
      .filter((timer) => timer.live)
      .sort((a, b) => a.at - b.at || a.order - b.order);
  const run = (timer: (typeof armed)[number]) => {
    timer.live = false;
    now = timer.at;
    timer.fire();
  };
  return {
    clock: handClock({
      now: () => now,
      monotonic: () => now as Monotonic,
      timer: (ms, fire) => {
        const timer = { ms, at: now + ms, order: order++, fire, live: true };
        armed.push(timer);
        return () => {
          timer.live = false;
        };
      },
    }),
    // The delays of the timers armed and not yet fired or cleared, soonest due
    // first.
    due: () => due().map((timer) => timer.ms),
    // Fires the soonest-due live timer, moving time to its moment.
    fire: () => {
      const [timer] = due();
      if (!timer) throw new Error("no timer is armed");
      run(timer);
    },
    // Moves time forward, firing each timer that comes due on the way.
    pass: (ms: number) => {
      const end = now + ms;
      for (let next = due()[0]; next && next.at <= end; next = due()[0])
        run(next);
      now = end;
    },
  };
}
