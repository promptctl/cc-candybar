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
