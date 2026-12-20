import { cellLen } from "@promptctl/rich-js";
import { scheduleAnimation, type AnimationClock } from "../../src/window-app/animation-scheduler";
import { cssColors } from "../../src/render/picture";
import { nothing } from "../../src/utils/nothing";
import type { Display } from "../guide-api";

// [LAW:locality-or-seam] What a sampled paint writes: one span per fitted
// run, and the bar that marks itself sampled. The bar's mount selects them.
export interface InkSpan {
  textContent: string | null;
  readonly style: { setProperty(property: string, value: string): void };
}
export interface InkedBar {
  readonly spans: readonly InkSpan[];
  readonly classList: { add(token: string): void; remove(token: string): void };
}

// [LAW:locality-or-seam] The painter's only ways out of motion: a fitted
// render from the player, or a failure the bar's warning shows.
interface Redraw {
  refresh(): void;
  failed(error: unknown): void;
}

// [LAW:types-are-the-program] The parts of a display the painter reads.
type Presented = Pick<Display, "window" | "lines" | "current">;

// [LAW:one-source-of-truth] Until a display sample commits, the spans
// still carry the colors and text of the original fitted runs.
export function windowRows(display: Presented) {
  return display.window?.painted ?? display.lines.map(line => ({ runs: line.flatMap(cell => cell.runs) }));
}

// [LAW:one-source-of-truth] A sampled view can turn a spinner inside an
// existing run. Only a new draw can change the fitted targets.
export function presentWindow(page: AnimationClock, bar: InkedBar, display: Presented, player: Redraw): () => void {
  if (!display.window || !display.current()) return nothing;
  const view = display.window;
  const { spans } = bar;
  const fitted = display.lines.flatMap(line => line.flatMap(cell => cell.runs));
  function paint(rows: NonNullable<typeof view.painted>) {
    const runs = rows.flatMap((row) => row.runs);
    if (runs.length !== fitted.length || spans.length !== fitted.length) return false;
    for (const [i, run] of runs.entries()) {
      const base = fitted[i]!;
      if (run.text === base.text) continue;
      // The sampler owns ink. Accessible names and signed links still
      // belong to the fitted reading.
      if (base.clickable || run.clickable || cellLen(run.text) !== cellLen(base.text)) return false;
    }
    runs.forEach((run, i) => {
      const { color, backgroundColor } = cssColors(run);
      const span = spans[i]!;
      if (span.textContent !== run.text) span.textContent = run.text;
      const { style } = span;
      style.setProperty("--fg", color);
      style.setProperty("--bg", backgroundColor);
    });
    bar.classList.add("sampled");
    return true;
  }
  let cancel = nothing;
  function tick() {
    // [LAW:single-enforcer] A hidden tab ends the display's lifetime, and
    // the player draws a new display when the visitor returns. So this is
    // the check that stops motion in a hidden tab, and the return starts
    // a fresh mount at the current moment instead of replaying frames.
    if (!display.current()) return;
    // [LAW:no-silent-failure] A frame callback has no caller to throw to.
    // Every failure in it reaches the bar's warning.
    try {
      const frame = view.sample();
      if (!frame || !paint(frame.rows)) return player.refresh();
      frame.commit?.();
      cancel = scheduleAnimation(page, frame.nextChangeMs, tick);
    } catch (error) {
      player.failed(error);
    }
  }
  // [LAW:dataflow-not-control-flow] A mount paints the latest committed
  // sample, or the fitted runs before any. React can keep a span across
  // readings with the same original text, and its last sampled glyph may
  // differ from this display's first frame.
  if (!paint(windowRows(display))) {
    player.refresh();
    return nothing;
  }
  cancel = scheduleAnimation(page, view.nextChangeMs(), tick);
  return () => {
    cancel();
    // The next view may reuse these nodes with a different base colour.
    bar.classList.remove("sampled");
  };
}
