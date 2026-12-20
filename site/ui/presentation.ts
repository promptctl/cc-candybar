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
  readonly classList: { toggle(token: string, force?: boolean): boolean };
}

// [LAW:locality-or-seam] The painter's only ways out of motion: a fitted
// render from the player, or a failure the bar's warning shows.
interface Redraw {
  refresh(): void;
  failed(error: unknown): void;
}

// [LAW:types-are-the-program] The parts of a display the painter reads.
type Presented = Pick<Display, "window" | "lines" | "current">;
type Rows = NonNullable<NonNullable<Display["window"]>["painted"]>;

const fittedRuns = (display: Presented) => display.lines.flatMap(line => line.flatMap(cell => cell.runs));

// [LAW:one-source-of-truth] Until a display sample commits, the spans
// still carry the colors and text of the original fitted runs.
export function windowRows(display: Presented) {
  return display.window?.painted ?? display.lines.map(line => ({ runs: line.flatMap(cell => cell.runs) }));
}

// [LAW:one-source-of-truth] A sample can turn a spinner inside an existing
// run. Only a new draw can change the fitted targets, so a sample that
// changes an action or a width does not paint.
function paint(bar: InkedBar, display: Presented, sample: Rows | undefined) {
  const fitted = fittedRuns(display);
  const runs = sample?.flatMap(row => row.runs) ?? fitted;
  const { spans } = bar;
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
  // The sampled colours override React's fitted ones only for a sample.
  bar.classList.toggle("sampled", sample !== undefined);
  return true;
}

// [LAW:single-enforcer] The one owner of what the spans show between
// renders, for every display the bar draws: React owns the spans and can
// replace any of them on a commit, so each commit repaints the latest
// committed sample into the spans it left, or the fitted runs when there
// is none (a display with no window, or before its first sample). React
// can also keep a span across readings with the same fitted text, while
// its last sampled glyph differs. An ended display still shows its last
// sample until the next one replaces it.
export function paintWindow(bar: InkedBar, display: Presented, player: Redraw) {
  if (!paint(bar, display, display.window?.painted)) player.refresh();
}

// [LAW:no-ambient-temporal-coupling] The display owns the motion clock.
// Each frame samples the renderer and paints into the spans the latest
// commit handed over.
export function animateWindow(page: AnimationClock, bar: () => InkedBar, display: Presented, player: Redraw): () => void {
  if (!display.window) return nothing;
  const view = display.window;
  let cancel = nothing;
  function tick() {
    // [LAW:single-enforcer] A hidden tab ends the display's lifetime, and
    // the player draws a new display when the visitor returns. So this is
    // the check that stops motion in a hidden tab, and the return starts
    // a fresh clock at the current moment instead of replaying frames.
    if (!display.current()) return;
    // [LAW:no-silent-failure] A frame callback has no caller to throw to.
    // Every failure in it reaches the bar's warning.
    try {
      const frame = view.sample();
      if (!frame || !paint(bar(), display, frame.rows)) return player.refresh();
      frame.commit?.();
      cancel = scheduleAnimation(page, frame.nextChangeMs, tick);
    } catch (error) {
      player.failed(error);
    }
  }
  cancel = scheduleAnimation(page, view.nextChangeMs(), tick);
  return () => cancel();
}
