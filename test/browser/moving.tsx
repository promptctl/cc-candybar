import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { cssColors } from "../../src/render/picture";

const nextFrame = () => new Promise(requestAnimationFrame);
const POWERLINE = /[-]/u;

// [LAW:verifiable-goals] A moving effect on the guide's bar, as Chrome
// paints it between full renders: the fitted emoji and powerline glyphs
// keep their text and widths, every span shows the renderer's sampled ink
// and background, and motion alone asks for no full render.
export async function moving(guide: Guide) {
  const notices = guide.apply(JSON.stringify({
    globals: { renderer: "web", effect: "wheel", webTransitions: false, endcaps: "powerline", palette: "tokyo-night" },
    segments: {
      snack: { template: "🍫 ☕ 🚀" },
      state: { template: "42 passed" },
    },
    root: { h: ["snack", "model", "state"] },
  }), 0);
  if (notices.length) throw Error(notices.join("\n"));
  // [LAW:no-ambient-temporal-coupling] The wheel turns once in 907 seconds.
  // Hold the guide's wall clock and turn it far enough to change each ink.
  const wall = Date.now;
  let time = wall();
  Date.now = () => time;
  const host = document.createElement("div");
  host.className = "grid-links web-bar";
  host.style.cssText = "position:absolute;left:0;top:0;width:1080px;white-space:pre;font:17px/24px Powerline,Menlo,Consolas,monospace;font-variant-ligatures:none";
  document.body.append(host);
  const root = createRoot(host);
  let renders = 0;
  const player = new Player(guide, () => {}, message => { throw Error(message); });
  player.refresh = () => void renders++;
  try {
    const display = await guide.render({ width: 120, rows: 8 });
    if (!display.window) throw Error("Expected the WebKit window renderer");
    flushSync(() => root.render(<Bar surface={pageBar(display)} player={player} />));
    const bar = host.querySelector<HTMLElement>(".bar")!;
    const spans = Array.from(bar.querySelectorAll<HTMLElement>("[data-ink]"));
    const fitted = spans.map(span => [span.textContent, span.getBoundingClientRect().width] as const);
    if (!fitted.some(([text]) => text?.includes("🍫")) || !fitted.some(([text]) => text && POWERLINE.test(text)))
      throw Error("The moving example lacks its emoji or powerline edges: " + JSON.stringify(fitted));
    const inks: string[] = [];
    for (let turn = 0; turn < 4; turn++) {
      time += 60_000;
      const before = inks.at(-1);
      for (let frame = 0; ; frame++) {
        await nextFrame();
        const ink = spans.map(span => getComputedStyle(span).color).join();
        if (bar.classList.contains("sampled") && ink !== before) { inks.push(ink); break; }
        if (frame === 120) throw Error("The wheel did not move on display frames after turn " + turn);
      }
      // [LAW:one-source-of-truth] The renderer's committed sample says what
      // each span shows. Where two neighbours converge, it lifts an edge's
      // ink to keep the boundary visible, so the edge is read from it too.
      const sampled = display.window.painted?.flatMap(row => row.runs);
      if (sampled?.length !== spans.length) throw Error("No committed sample for turn " + turn);
      for (const [i, span] of spans.entries()) {
        const [text, width] = fitted[i]!;
        if (span.textContent !== text || span.getBoundingClientRect().width !== width)
          throw Error(`Span ${i} changed from ${JSON.stringify([text, width])} to ${JSON.stringify([span.textContent, span.getBoundingClientRect().width])}`);
        const expected = document.createElement("i");
        Object.assign(expected.style, cssColors(sampled[i]!));
        bar.append(expected);
        const want = getComputedStyle(expected);
        const shown = getComputedStyle(span);
        const pair = (style: CSSStyleDeclaration) => style.color + " on " + style.backgroundColor;
        if (pair(shown) !== pair(want)) throw Error(`Span ${i} ${JSON.stringify(text)} shows ${pair(shown)}, not the sampled ${pair(want)}`);
        expected.remove();
      }
    }
    if (renders) throw Error(`Motion alone asked for ${renders} full renders`);
  } finally {
    Date.now = wall;
    root.unmount();
    host.remove();
  }
}
