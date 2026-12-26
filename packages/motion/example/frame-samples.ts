export interface FrameReading {
  fps: number;
  peakMs: number;
}

export const intervalMs = 250;

// [LAW:effects-at-boundaries] Count completed frames against elapsed wall time.
// One stall is one long interval, even if it spans several reporting windows.
export function frameSamples(report: (reading: FrameReading) => void) {
  let previous: number | undefined;
  let sample: number | undefined;
  let elapsed = 0;
  let frames = 0;
  let peakMs = 0;

  function flush() {
    if (!frames) return;
    report({ fps: (1000 * frames) / elapsed, peakMs });
    elapsed = frames = peakMs = 0;
  }

  function frame(now: number, id?: number) {
    if (id !== undefined && id === sample) return;
    sample = id;
    if (previous !== undefined && now > previous) {
      const delta = now - previous;
      elapsed += delta;
      frames++;
      peakMs = Math.max(peakMs, delta);
      if (elapsed >= intervalMs) flush();
    }
    previous = now;
  }

  function pause() {
    flush();
    previous = undefined;
  }

  return { frame, pause };
}
