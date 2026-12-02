import { DEBOUNCE_MS, POLL_MS } from "../../src/daemon/cache/watchers";
import { heldClock } from "./held-clock";

// Advance the registry far enough for a changed path to reach its consumer.
export function watchClock() {
  const clock = heldClock(new Date(0));
  return {
    ...clock,
    sweep: () => clock.advance(POLL_MS + DEBOUNCE_MS),
  };
}
