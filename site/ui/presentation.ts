import { nextAnimationSchedule } from "../../src/window-app/animation-scheduler";
import { cssColors } from "../../src/window-app/rows";
import type { Player } from "./player";
import type { Display } from "../guide-api";

// [LAW:one-source-of-truth] Until a display sample commits, the spans
// still carry the colors and text of the original fitted runs.
export function windowRows(display: Display) {
  return display.window?.painted ?? display.lines.map(line => ({ runs: line.flatMap(cell => cell.runs) }));
}

// [LAW:one-source-of-truth] A sampled view owns paint only. New text or
// different run boundaries require the renderer to fit a fresh set of targets.
export function presentWindow(bar: HTMLElement, view: NonNullable<Display["window"]>, player: Player) {
  const spans = Array.from(bar.querySelectorAll<HTMLElement>("[data-ink]"));

  function paint(rows: NonNullable<typeof view.painted>) {
    const runs = rows.flatMap((row) => row.runs);
    if (runs.length !== spans.length || runs.some((run, i) => run.text !== spans[i]!.textContent))
      return false;
    runs.forEach((run, i) => {
      const { color, backgroundColor } = cssColors(run);
      const { style } = spans[i]!;
      style.setProperty("--fg", color);
      style.setProperty("--bg", backgroundColor);
    });
    bar.classList.add("sampled");
    return true;
  }
  let cancel = () => {};
  function tick() {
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
    function display() {
      const id = requestAnimationFrame(tick);
      cancel = () => cancelAnimationFrame(id);
    }
    if (when.kind === "frame") display();
    if (when.kind === "timer") {
      const timer = window.setTimeout(display, when.delayMs);
      cancel = () => clearTimeout(timer);
    }
  }
  function visible() {
    cancel();
    if (!document.hidden) player.refresh();
  }
  if (view.painted && !paint(view.painted)) return player.refresh();
  document.addEventListener("visibilitychange", visible);
  schedule(view.nextChangeMs());
  return () => {
    cancel();
    document.removeEventListener("visibilitychange", visible);
    // The next view may reuse these nodes with a different base colour.
    bar.classList.remove("sampled");
  };
}
