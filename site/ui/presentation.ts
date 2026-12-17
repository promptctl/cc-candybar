import { cellLen } from "@promptctl/rich-js";
import { nextAnimationSchedule } from "../../src/window-app/animation-scheduler";
import { cssColors } from "../../src/window-app/rows";
import type { Player } from "./player";
import type { Display } from "../guide-api";

// [LAW:one-source-of-truth] Until a display sample commits, the spans
// still carry the colors and text of the original fitted runs.
export function windowRows(display: Display) {
  return display.window?.painted ?? display.lines.map(line => ({ runs: line.flatMap(cell => cell.runs) }));
}

// [LAW:one-source-of-truth] A sampled view can turn a spinner inside an
// existing run. Only a new draw can change the fitted targets.
export function presentWindow(bar: HTMLElement, display: Display, player: Player) {
  if (!display.window || !display.current()) return;
  const view = display.window;
  const spans = Array.from(bar.querySelectorAll<HTMLElement>("[data-ink]"));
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
    const when = nextAnimationSchedule(!document.hidden, document.visibilityState, delay);
    function request() {
      if (!mounted || !display.current()) return;
      const id = requestAnimationFrame(tick);
      cancel = () => cancelAnimationFrame(id);
    }
    if (when.kind === "frame") request();
    if (when.kind === "timer") {
      const timer = window.setTimeout(request, when.delayMs);
      cancel = () => clearTimeout(timer);
    }
  }
  function visible() {
    cancel();
    if (!document.hidden) player.refresh();
  }
  // React can keep a span across readings with the same original text.
  // Its last sampled glyph may differ from this display's first frame.
  if (view.painted) {
    if (!paint(view.painted)) return player.refresh();
  } else spans.forEach((span, i) => {
    if (span.textContent !== fitted[i]!.text) span.textContent = fitted[i]!.text;
  });
  document.addEventListener("visibilitychange", visible);
  schedule(view.nextChangeMs());
  return () => {
    mounted = false;
    cancel();
    document.removeEventListener("visibilitychange", visible);
    // The next view may reuse these nodes with a different base colour.
    bar.classList.remove("sampled");
  };
}
