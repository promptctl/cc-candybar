import { ColorRgba, contrastRatio } from "@promptctl/rich-js";
import type { Guide } from "../../site/guide-api";
import { TEXT_MIN_CONTRAST } from "../../src/themes/decor";
import { panelOf, send } from "./runner";
import { openStage } from "./stage";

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
    format: "png", captureBeyondViewport: true,
    clip: { x: rect.left + scrollX, y: rect.top + scrollY, width: rect.width, height: rect.height, scale: 1 / devicePixelRatio },
  })) as { data: string };
  const image = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
  const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
  ctx.drawImage(image, 0, 0);
  const { data: pixels, width } = ctx.getImageData(0, 0, image.width, image.height);
  image.close();
  return (x: number, y: number): Rgb => {
    const i = (Math.round(y) * width + Math.round(x)) * 4;
    return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
  };
}

// [LAW:verifiable-goals] A reading stays legible while the light crosses
// it. Compare fully inked pixels to the ground next to them in Chrome's
// own rendering, in the Qwen recipe's palette, a light one and another dark
// one. A stalled meter rests on a glyph. Reduced motion parks the activity
// light over the middle of its reading for the whole turn, so the pictures
// compared are the ones a visitor keeps seeing.
export async function legible(guide: Guide) {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  try {
    const problems: string[] = [];
    for (const palette of ["rose-pine", "catppuccin-latte", "dracula"])
      problems.push(...await readings(guide, palette));
    if (problems.length) throw Error(problems.join("\n"));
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

// [LAW:one-source-of-truth] Motion paints both text and light onto one
// surface. Render the same recipe with and without its meter declarations,
// so Chrome supplies both halves of the comparison.
async function readings(guide: Guide, palette: string) {
  const stage = openStage(guide);
  async function paint(lit: boolean) {
    const notices = guide.apply(JSON.stringify({
      globals: { renderer: "web", effect: "none", palette, webTransitions: false },
      segments: Object.fromEntries(Object.entries(READINGS).map(([name, { light, text }]) =>
        [name, { template: lit ? light + text : text }])),
      root: { h: Object.keys(READINGS) },
    }), 0);
    if (notices.length) throw Error(notices.join("\n"));
    await stage.show(await guide.render({ width: 100, rows: 8 }));
    const frame = stage.host.querySelector("iframe")!;
    const image = await capture(frame.getBoundingClientRect());
    stage.reported();
    return image;
  }
  try {
    const lit = await paint(true);
    stage.unmount();
    // Use the unlit rendering's colours to identify fully covered pixels.
    // The panel can adjust the palette of an illuminated reading.
    const unlit = await paint(false);
    return judge(panelOf(stage.host), unlit, lit).map(problem => palette + " " + problem);
  } finally {
    stage.close();
  }
}

type Pixels = Awaited<ReturnType<typeof capture>>;
function judge(doc: Document, unlit: Pixels, lit: Pixels) {
  const labels = Array.from(doc.querySelectorAll<HTMLElement>(".row button"));
  return Object.values(READINGS).map(({ text }) => {
    const span = labels.find(label => label.textContent!.includes(text));
    if (!span) return `${JSON.stringify(text)} was not drawn as one reading`;
    const style = doc.defaultView!.getComputedStyle(span);
    const ink = srgb(style.color, `${JSON.stringify(text)}'s ink`);
    const ground = srgb(style.backgroundColor, `${JSON.stringify(text)}'s ground`);
    const box = span.getBoundingClientRect();
    // An antialiased edge blends ink with paper. Find the first pure
    // background across that edge, at most one blended pixel away.
    const matches = (a: Rgb, b: Rgb) => a.every((channel, i) => channel === b[i]);
    const floor = Math.min(TEXT_MIN_CONTRAST, contrast(ink, ground));
    let paper: Rgb | undefined;
    let shown = false;
    let pairs = 0;
    let worst: { at: string; ratio: number } | undefined;
    for (let y = box.top + 1; y < box.bottom - 1; y++)
      for (let x = box.left + 1; x < box.right - 1; x++) {
        // The light varies across a flat background. A palette change
        // alone could recolour the whole reading without lighting it.
        const pixel = unlit(x, y);
        if (!shown && matches(pixel, ground)) {
          paper ??= lit(x, y);
          shown = !matches(paper, lit(x, y));
        }
        if (!matches(pixel, ink)) continue;
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
          const distance = matches(unlit(x + dx, y + dy), ground) ? 1 : 2;
          const bx = x + distance * dx;
          const by = y + distance * dy;
          if (bx < box.left || bx >= box.right || by < box.top || by >= box.bottom ||
              !matches(unlit(bx, by), ground)) continue;
          const ratio = contrast(lit(x, y), lit(bx, by));
          pairs++;
          if (ratio < floor && !(worst && worst.ratio <= ratio))
            worst = { at: `${Math.round(x - box.left)},${Math.round(y - box.top)} (${lit(x, y)} over ${lit(bx, by)})`, ratio };
        }
      }
    if (!shown) return `${JSON.stringify(text)} shows no light`;
    if (!pairs) return `${JSON.stringify(text)} gave no inked pixel beside its ground to judge`;
    return worst
      ? `${JSON.stringify(text)} falls to ${worst.ratio.toFixed(3)}:1 from ${floor.toFixed(3)}:1 at ${worst.at} px (${pairs} pairs)`
      : "";
  }).filter(Boolean);
}
