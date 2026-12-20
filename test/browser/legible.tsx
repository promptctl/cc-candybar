import { ColorRgba, contrastRatio } from "@promptctl/rich-js";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Guide } from "../../site/guide-api";
import { Bar } from "../../site/ui/bar";
import { TEXT_MIN_CONTRAST } from "../../src/themes/decor";
import { pageBar } from "../../site/ui/controls";
import { Player } from "../../site/ui/player";
import { nextFrame, send, until } from "./runner";

type Rgb = readonly [number, number, number];
const contrast = (a: Rgb, b: Rgb) => contrastRatio(new ColorRgba(...a), new ColorRgba(...b));

// An opaque CSS colour as Chrome draws it in sRGB, read back from a pixel.
const swatch = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
function srgb(css: string, what: string): Rgb {
  swatch.clearRect(0, 0, 1, 1);
  swatch.fillStyle = css;
  swatch.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = swatch.getImageData(0, 0, 1, 1).data;
  if (a !== 255) throw Error(`${what} ${css} is not an opaque colour`);
  return [r!, g!, b!];
}

// The page as Chrome composites it, over a CSS rectangle, one pixel per CSS px.
async function capture(rect: DOMRect) {
  const { data } = (await send("Page.captureScreenshot", {
    format: "png",
    clip: { x: rect.left, y: rect.top, width: rect.width, height: rect.height, scale: 1 / devicePixelRatio },
  })) as { data: string };
  const image = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
  const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
  return (x: number, y: number): Rgb => {
    const i = (Math.round(y) * image.width + Math.round(x)) * 4;
    return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
  };
}

// [LAW:verifiable-goals] A reading stays legible while the light crosses
// it: every pixel a glyph fully inks keeps its contrast against the ground
// beside it, as Chrome composites the page, in the Qwen recipe's palette, a
// light one and another dark one. The light is there to cross them: each
// reading shows it. A stalled meter's edge rests on a glyph of its reading,
// and reduced motion parks the activity band over the middle of its reading
// for the whole turn at full strength: the light's worst case, and a
// still one, so the pictures compared are the ones a visitor keeps seeing.
export async function legible(guide: Guide) {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  try {
    for (const palette of ["rose-pine", "catppuccin-latte", "dracula"]) await readings(guide, palette);
  } finally {
    await send("Emulation.setEmulatedMedia", { features: [] });
  }
}

// [LAW:one-source-of-truth] The readings the phase sets are the ones it
// judges, each by its own text.
const READINGS = {
  load: { light: "{{ webMeter 37 100 }}", text: "Loading 37% · Qwen3.5 4B" },
  flow: { light: "{{ webFlow 0 }}", text: "Writing the reply…" },
  window: { light: "{{ webMeter 1204 4096 }}", text: "Context 1,204/4,096" },
};

async function readings(guide: Guide, palette: string) {
  const notices = guide.apply(JSON.stringify({
    globals: { renderer: "web", palette, webTransitions: false },
    segments: Object.fromEntries(Object.entries(READINGS).map(([name, { light, text }]) => [name, { template: light + text }])),
    root: { h: Object.keys(READINGS) },
  }), 0);
  if (notices.length) throw Error(notices.join("\n"));
  const host = document.createElement("div");
  host.className = "grid-links web-bar";
  host.style.cssText = "position:absolute;left:0;top:0;width:1080px;white-space:pre;font:17px/24px Powerline,Menlo,Consolas,monospace;font-variant-ligatures:none";
  document.body.append(host);
  const root = createRoot(host);
  const failures: string[] = [];
  const player = new Player(guide, () => {}, (message) => void failures.push(message));
  try {
    const display = await guide.render({ width: 120, rows: 8 });
    if (!display.window) throw Error("Expected the WebKit window renderer");
    flushSync(() => root.render(<Bar surface={pageBar(display)} player={player} />));
    await document.fonts.ready;
    const bar = host.querySelector<HTMLElement>(".bar")!;
    const light = bar.querySelector<HTMLCanvasElement>(":scope > canvas:not(.prism-wake)");
    if (!light) throw Error("The bar mounted no motion layer");
    await until("the motion layer to size itself", () => light.width > 0);
    await nextFrame();
    const judged = await judge(bar, light, Object.values(READINGS).map(({ text }) => text));
    // A painter rewrites a reading's text in place, between layouts, on each
    // sampled frame of an animated text. The capitals rise where the old
    // text's halo does not reach, so a mask left on the old text lights them.
    const flow = Array.from(bar.querySelectorAll<HTMLElement>("[data-motion]")).find(
      (span) => span.textContent === READINGS.flow.text,
    );
    const retyped = "Writing THE REPLY…";
    if (flow) {
      flow.textContent = retyped;
      await nextFrame();
    }
    const rejudged = flow ? await judge(bar, light, [retyped]) : [];
    const lines = [...judged, ...rejudged.map((line) => "Rewritten in place, " + line)];
    const problems = [...lines, ...failures];
    if (problems.length) throw Error(`In ${palette}:\n` + problems.join("\n"));
  } finally {
    root.unmount();
    host.remove();
  }
}

// Each text's reading, judged as Chrome composites the bar with and without
// the light.
async function judge(bar: HTMLElement, light: HTMLCanvasElement, texts: readonly string[]) {
  const area = bar.getBoundingClientRect();
  light.style.visibility = "hidden";
  const unlit = await capture(area);
  light.style.visibility = "";
  const lit = await capture(area);
  const spans = Array.from(bar.querySelectorAll<HTMLElement>("[data-motion]"));
  return texts.map((text) => {
    const span = spans.find((drawn) => drawn.textContent === text);
    if (!span) return `${JSON.stringify(text)} was not drawn as one reading`;
    const style = getComputedStyle(span);
    const ink = srgb(style.color, `${JSON.stringify(text)}'s ink`);
    const ground = srgb(style.backgroundColor, `${JSON.stringify(text)}'s ground`);
    const box = span.getBoundingClientRect();
    // How much of the ink a pixel of the unlit page carries.
    const along = ink.map((c, i) => c - ground[i]!);
    if (along.every((d) => d === 0)) return `${JSON.stringify(text)} is inked in its ground's colour`;
    const coverage = (rgb: Rgb) =>
      rgb.reduce((n, c, i) => n + (c - ground[i]!) * along[i]!, 0) / along.reduce((n, d) => n + d * d, 0);
    let shown = false;
    let pairs = 0;
    let worst: { at: string; ratio: number; floor: number } | undefined;
    for (let y = box.top - area.top + 1; y < box.bottom - area.top - 1; y++)
      for (let x = box.left - area.left + 1; x < box.right - area.left - 1; x++) {
        if (unlit(x, y).some((c, i) => c !== lit(x, y)[i])) shown = true;
        if (coverage(unlit(x, y)) < 0.9) continue;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
          if (coverage(unlit(x + dx, y + dy)) > 0.1) continue;
          // The ground under a reading is not one colour (an effect can
          // shade it), so each pair answers to its own unlit contrast.
          const floor = Math.min(TEXT_MIN_CONTRAST, contrast(unlit(x, y), unlit(x + dx, y + dy)));
          const ratio = contrast(lit(x, y), lit(x + dx, y + dy));
          pairs++;
          if (ratio < floor && !(worst && worst.ratio <= ratio))
            worst = { at: `${Math.round(x - box.left + area.left)},${Math.round(y - box.top + area.top)}`, ratio, floor };
        }
      }
    if (!shown) return `${JSON.stringify(text)} shows no light`;
    if (!pairs) return `${JSON.stringify(text)} gave no inked pixel beside its ground to judge`;
    return worst
      ? `${JSON.stringify(text)} falls to ${worst.ratio.toFixed(2)}:1 from ${worst.floor.toFixed(2)}:1 at ${worst.at} px`
      : "";
  }).filter(Boolean);
}
