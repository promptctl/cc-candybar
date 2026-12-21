import {
  scheduleAnimation,
  type AnimationClock,
} from "../render/animation-scheduler.js";

// [LAW:no-ambient-temporal-coupling] A visibility change restarts the
// clock with only the time left on the displayed frame.
export function animatePanel(
  child: Omit<AnimationClock, "performance"> & {
    document: {
      addEventListener(type: "visibilitychange", change: () => void): void;
      removeEventListener(type: "visibilitychange", change: () => void): void;
    };
  },
  now: () => number,
  until: number,
  paint: () => number | undefined,
): () => void {
  const start = () => scheduleAnimation(child, until - now(), tick);
  function tick() {
    const taken = now();
    const hold = paint();
    if (hold === undefined) return;
    until = taken + hold;
    cancel = start();
  }
  let cancel = start();
  const restart = () => {
    cancel();
    cancel = start();
  };
  child.document.addEventListener("visibilitychange", restart);
  return () => {
    child.document.removeEventListener("visibilitychange", restart);
    cancel();
  };
}
