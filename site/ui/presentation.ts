import { cellLen } from "@promptctl/rich-js";
import { scheduleAnimation, type AnimationClock } from "../../src/window-app/animation-scheduler";
import { cssColors } from "../../src/render/picture";
import type { Display } from "../guide-api";

// [LAW:no-ambient-temporal-coupling] The page owns the display clock and
// the tab's visibility. The bar's mount hands in the real window.
export type PresentationPage = AnimationClock & {
  readonly document: AnimationClock["document"] & Pick<EventTarget, "addEventListener" | "removeEventListener">;
};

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

// A paint that cannot apply asks the player for a fitted render.
interface Redraw {
  refresh(): void;
  failed(error: unknown): void;
}

// [LAW:one-source-of-truth] Until a display sample commits, the spans
// still carry the colors and text of the original fitted runs.
export function windowRows(display: Display) {
  return display.window?.painted ?? display.lines.map(line => ({ runs: line.flatMap(cell => cell.runs) }));
}

// [LAW:one-source-of-truth] A sampled view can turn a spinner inside an
// existing run. Only a new draw can change the fitted targets.
export function presentWindow(page: PresentationPage, bar: InkedBar, display: Display, player: Redraw) {
  if (!display.window || !display.current()) return;
  const view = display.window;
  const { spans } = bar;
  const fitted = display.lines.flatMap(line => line.flatMap(cell => cell.runs));

  if (fitted.length !== spans.length) return player.refresh();
  function paint(rows: NonNullable<typeof view.painted>) {
    const runs = rows.flatMap((row) => row.runs);
    if (runs.length !== fitted.length) return false;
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
  const hidden = () => page.document.visibilityState === "hidden";
  let cancel = () => {};
  let mounted = true;
  function tick() {
    if (!mounted || !display.current()) return;
    let frame;
    try {
      frame = view.sample();
    } catch (error) {
      player.failed(error);
      return;
    }
    if (!frame || !paint(frame.rows)) return player.refresh();
    frame.commit?.();
    schedule(frame.nextChangeMs);
  }
  function schedule(delay: number) {
    // The guide has no native panel that can remain visible over a hidden page.
    if (hidden()) return;
    cancel = scheduleAnimation(page, delay, tick);
  }
  function visible() {
    cancel();
    if (!hidden()) player.refresh();
  }
  // React can keep a span across readings with the same original text.
  // Its last sampled glyph may differ from this display's first frame.
  if (view.painted) {
    if (!paint(view.painted)) return player.refresh();
  } else spans.forEach((span, i) => {
    if (span.textContent !== fitted[i]!.text) span.textContent = fitted[i]!.text;
  });
  page.document.addEventListener("visibilitychange", visible);
  schedule(view.nextChangeMs());
  return () => {
    mounted = false;
    cancel();
    page.document.removeEventListener("visibilitychange", visible);
    // The next view may reuse these nodes with a different base colour.
    bar.classList.remove("sampled");
  };
}
