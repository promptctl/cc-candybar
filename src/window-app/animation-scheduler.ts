import {
  displayWake,
  type DisplayClock,
} from "../render/animation-scheduler.js";

// [LAW:no-ambient-temporal-coupling] The drawing's validity starts when
// the sample is taken, before the work of painting.
export function animatePanel(
  child: Omit<DisplayClock, "performance">,
  now: () => number,
  until: number,
  paint: () => number | undefined,
): () => void {
  const wake = displayWake(child, now, () => {
    const taken = now();
    const hold = paint();
    if (hold !== undefined) wake.request(taken + hold);
  });
  wake.request(until);
  return wake.dispose;
}
