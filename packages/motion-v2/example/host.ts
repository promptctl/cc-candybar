import type { Elapsed, Advance } from "@promptctl/candymotion";
import { result } from "./result.js";
// Pass the monotonic host instant through which elapsed time has been
// accounted for. Only a live timer can hand control back to the clock.
export function host(
  time: { readonly wake: { delay: { value: number } } | undefined },
  arm: (delay: number, fire: () => boolean) => () => void,
) {
  let armed:
    | { at: number; cancel: () => void; fire: () => boolean }
    | undefined;
  return function update(now: number) {
    const wake = time.wake;
    const at = wake && now + wake.delay.value;
    if (armed?.at === at) return;
    const old = armed;
    armed = undefined;
    old?.cancel();
    if (!wake || at === undefined) return;
    function fire() {
      if (armed?.fire !== fire) return false;
      armed = undefined;
      return true;
    }
    armed = { at, fire, cancel: arm(wake.delay.value, fire) };
  };
}

export function playback<
  T extends {
    elapse: (ms: Elapsed) => Advance;
    setRate: (rate: number, elapsed: Elapsed) => Advance;
  },
>(time: T, start: number) {
  // Quantize host instants once, before subtraction. Differences of
  // fractional JS milliseconds can put an input on the preceding tick.
  const micros = (now: number) => Math.round(now * 1000);
  let through = micros(start);
  function account(now: number, submit: (elapsed: Elapsed) => Advance) {
    const at = micros(now);
    const outcome = submit({
      unit: "host ms",
      value: (at - through) / 1000,
    });
    through = at;
    return outcome;
  }
  return {
    advance(now: number) {
      return account(now, time.elapse);
    },
    input<T>(act: () => T) {
      return (now: number) => {
        result(account(now, time.elapse));
        return act();
      };
    },
    time,
    speed(now: number, rate: number) {
      result(account(now, (elapsed) => time.setRate(rate, elapsed)));
    },
  };
}
