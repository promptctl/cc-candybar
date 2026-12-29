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

export interface FrameSource {
  postMessage(request: "next" | "stop"): Promise<number | null>;
}

// A running transition consumes display time. Long-lived controls above
// retain their own deadlines and don't keep the display link running.
export function playFrames(
  child: DisplayClock,
  source: FrameSource | undefined,
  paint: (elapsedMs: number) => void,
  failed: (error: Error) => void,
  submit?: () => Promise<boolean>,
): () => void {
  const now = () => child.performance.now();
  let active = true;
  let start = now();
  function browser() {
    return animatePanel(child, now, start, () => {
      paint(now() - start);
      return active ? 0 : undefined;
    });
  }
  let stop: () => void;
  async function play(display: FrameSource) {
    while (active) {
      const target = await display.postMessage("next");
      if (!active) return;
      if (target == null) {
        stop = browser();
        return;
      }
      // Map the last target to the page clock before drawing. A fallback
      // includes time spent waiting for the upload or the next display.
      start = now() - target;
      paint(target);
      if (!active || !submit || (await submit())) continue;
      if (!active) return;
      stop();
      stop = browser();
      return;
    }
  }
  if (source) {
    stop = () => {
      // The next transition can already own the canvas by the time
      // teardown replies. Only an active request can fail a drawing.
      void source.postMessage("stop").catch(console.warn);
    };
    void play(source).catch((error) => {
      if (active) failed(error);
    });
  } else stop = browser();
  return () => {
    if (!active) return;
    active = false;
    stop();
  };
}
