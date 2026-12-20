import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Guide } from "../../site/guide-api";
import { Bar, inkedBar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { cssColors } from "../../src/render/picture";
import type { AnimationClock } from "../../src/window-app/animation-scheduler";
import { POWERLINE } from "../helpers/powerline";
import { nextFrame } from "./workspace";

const EDGES = Object.values(POWERLINE);

// [LAW:verifiable-goals] A moving effect on the guide's bar, as Chrome
// paints it between full renders: the fitted emoji and powerline glyphs
// keep their text and widths, every span shows the renderer's sampled ink
// and background, a linked cell that becomes unavailable mid-motion keeps
// moving, motion alone asks for no full render, and a hidden tab stops it.
export async function moving(guide: Guide) {
  const notices = guide.apply(JSON.stringify({
    globals: { renderer: "web", effect: "wheel", webTransitions: false, endcaps: "powerline", palette: "tokyo-night" },
    actions: { go: { settings: [{ key: "renderer", value: "web" }] } },
    segments: {
      snack: { template: "🍫 ☕ 🚀" },
      state: { template: '42 passed {{ action "go" "retry" }}' },
    },
    root: { h: ["snack", "model", "state"] },
  }), 0);
  if (notices.length) throw Error(notices.join("\n"));
  // [LAW:no-ambient-temporal-coupling] The wheel turns once in 907 seconds.
  // Hold the guide's wall clock and turn it far enough to change each ink,
  // and hold the bar's display clock, so a turn samples when the phase runs
  // what the display scheduled rather than when a real timer fires.
  const wall = Date.now;
  let time = wall();
  const scheduled = new Map<number, () => void>();
  let ids = 0;
  const later = (tick: () => void) => (scheduled.set(++ids, tick), ids);
  const clock: AnimationClock = {
    document,
    requestAnimationFrame: later,
    setTimeout: later,
    cancelAnimationFrame: (id) => void scheduled.delete(id),
    clearTimeout: (id) => void scheduled.delete(id),
  };
  // Runs each timer and frame the display has scheduled, then lets the
  // page commit what they changed.
  async function step() {
    const ticks = [...scheduled.values()];
    scheduled.clear();
    for (const tick of ticks) tick();
    await nextFrame();
    if (failures.length) throw Error(failures.join("\n"));
  }
  const host = document.createElement("div");
  host.className = "grid-links web-bar";
  host.style.cssText = "position:absolute;left:0;top:0;width:1080px;white-space:pre;font:17px/24px Powerline,Menlo,Consolas,monospace;font-variant-ligatures:none";
  document.body.append(host);
  const root = createRoot(host);
  let renders = 0;
  // [LAW:no-silent-failure] The painter reports a failed frame from inside a
  // frame callback, where a throw would reach no one. Hold it for the loop.
  const failures: string[] = [];
  const player = new Player(guide, () => {}, message => void failures.push(message));
  player.refresh = () => void renders++;
  let unlisten = () => {};
  try {
    Date.now = () => time;
    const display = await guide.render({ width: 120, rows: 8 });
    if (!display.window) throw Error("Expected the WebKit window renderer");
    flushSync(() => root.render(<Bar surface={pageBar(display)} player={player} clock={clock} />));
    await document.fonts.ready;
    const bar = host.querySelector<HTMLElement>(".bar")!;
    // A linked cell that changes availability replaces its button's spans.
    const spans = () => inkedBar(bar).spans;
    const ink = () => spans().map(span => getComputedStyle(span).color).join();
    const fitted = spans().map(span => [span.textContent, span.getBoundingClientRect().width] as const);
    const shows = (glyphs: readonly string[]) => fitted.some(([text]) => glyphs.some(glyph => text?.includes(glyph)));
    if (!shows(["🍫"]) || !shows(EDGES) || !bar.querySelector("button[data-action]:enabled"))
      throw Error("The moving example lacks its emoji, powerline edges or action: " + JSON.stringify(fitted));
    const inks: string[] = [];
    for (let turn = 0; turn < 4; turn++) {
      // Only the always-settled bar is available, as during a renderer switch.
      if (turn === 2) player.controls.show(new Set([null]));
      time += 60_000;
      const before = inks.at(-1);
      // A change's timer asks for a display frame, and that frame samples.
      for (let steps = 1; ; steps++) {
        await step();
        const shown = ink();
        if (bar.classList.contains("sampled") && shown !== before) { inks.push(shown); break; }
        if (steps === 3) throw Error(`The wheel did not move after turn ${turn}, with ${scheduled.size} ticks scheduled`);
      }
      if (turn >= 2 && !bar.querySelector("button[data-action]:disabled"))
        throw Error("The action stayed available after the settled set left it out");
      // [LAW:one-source-of-truth] The renderer's committed sample says what
      // each span shows. Where two neighbours converge, it lifts an edge's
      // ink to keep the boundary visible, so the edge is read from it too.
      const sampled = display.window.painted?.flatMap(row => row.runs);
      const shown = spans();
      if (sampled?.length !== shown.length) throw Error("No committed sample for turn " + turn);
      for (const [i, span] of shown.entries()) {
        const [text, width] = fitted[i]!;
        if (span.textContent !== text || span.getBoundingClientRect().width !== width)
          throw Error(`Span ${i} changed from ${JSON.stringify([text, width])} to ${JSON.stringify([span.textContent, span.getBoundingClientRect().width])}`);
        // The sample's colours as every span is given them (pinned by the
        // colour mapping's own unit test), read through a swatch so both
        // sides are in computed form. This asks whether Chrome shows them.
        const swatch = document.createElement("i");
        Object.assign(swatch.style, cssColors(sampled[i]!));
        bar.append(swatch);
        const pair = (style: CSSStyleDeclaration) => style.color + " on " + style.backgroundColor;
        const want = pair(getComputedStyle(swatch));
        swatch.remove();
        if (pair(getComputedStyle(span)) !== want)
          throw Error(`Span ${i} ${JSON.stringify(text)} shows ${pair(getComputedStyle(span))}, not the sampled ${want}`);
      }
    }
    if (renders) throw Error(`Motion alone asked for ${renders} full renders`);

    // A hidden tab, as the browser reports one. The player ends the
    // display's lifetime, so the bar stops moving, and the visitor's return
    // asks for a fresh draw at the current moment. (A request while hidden
    // draws nothing: the player holds it until the tab shows.)
    unlisten = player.listen();
    const hide = (hidden: boolean) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    hide(true);
    if (display.current()) throw Error("Hiding the tab left the display current");
    const still = ink();
    time += 60_000;
    for (let steps = 0; steps < 3; steps++) await step();
    if (ink() !== still) throw Error("The bar kept painting in a hidden tab");
    const asked = renders;
    hide(false);
    if (renders === asked) throw Error("The visitor's return asked for no fresh draw");
    if (failures.length) throw Error(failures.join("\n"));
  } finally {
    unlisten();
    Reflect.deleteProperty(document, "hidden");
    Reflect.deleteProperty(document, "visibilityState");
    Date.now = wall;
    root.unmount();
    host.remove();
  }
}
