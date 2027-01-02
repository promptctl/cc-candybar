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

interface FramePlayback {
  paint(elapsedMs: number): boolean;
  complete(): void;
  failed(error: Error): void;
}

interface FrameSink {
  submit(): Promise<boolean>;
  drain(): Promise<void>;
}

// A running transition consumes display time. Long-lived controls above
// retain their own deadlines and don't keep the display link running.
export function playFrames(
  child: DisplayClock,
  source: FrameSource | undefined,
  playback: FramePlayback,
  sink?: FrameSink,
  now = () => child.performance.now(),
): () => void {
  let active = true;
  let start = now();
  function cancel() {
    if (!active) return;
    active = false;
    stop();
  }
  function complete() {
    if (!active) return;
    cancel();
    playback.complete();
  }
  function browser() {
    return animatePanel(child, now, start, () => {
      if (!playback.paint(now() - start)) complete();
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
      const moving = playback.paint(target);
      if (!active) return;
      const accepted = !sink || (await sink.submit());
      if (!active) return;
      if (!moving) {
        if (accepted && sink) await sink.drain();
        complete();
        return;
      }
      if (!accepted) {
        stop();
        stop = browser();
        return;
      }
    }
  }
  if (source) {
    stop = () => {
      // The next transition can already own the canvas by the time
      // teardown replies. Only an active request can fail a drawing.
      void source.postMessage("stop").catch(console.warn);
    };
    void play(source).catch((error) => {
      if (active) playback.failed(error);
    });
  } else stop = browser();
  return cancel;
}
