import type { Glyph, Rect } from "../../../src/render/picture";
import { artwork, letters, type Frame } from "./fit";

const font = '18px Powerline, Menlo, Consolas, "Liberation Mono", monospace';
const density = 2;
function canvas(width: number, height: number) {
  const sheet = document.createElement("canvas");
  sheet.width = density * width;
  sheet.height = density * height;
  const ctx = sheet.getContext("2d")!;
  ctx.scale(density, density);
  ctx.font = font;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  return ctx;
}

function paper(ctx: CanvasRenderingContext2D, g: Glyph) {
  const { x, y, w, h } = g.box;
  if (g.paper) {
    ctx.fillStyle = g.paper;
    ctx.fillRect(x, y, w, h);
  }
  if (g.part?.kind !== "join") return;
  // Fit the actual separator glyph to its cell. The reversed leading
  // arrow cuts out terminal ground. An unbacked tail remains transparent.
  const metrics = ctx.measureText(g.text);
  ctx.save();
  if (g.ink === "transparent") ctx.globalCompositeOperation = "destination-out";
  else ctx.fillStyle = g.foreground;
  ctx.translate(x, y);
  ctx.scale(w / (metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight),
    h / (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent));
  ctx.fillText(g.text, metrics.actualBoundingBoxLeft, metrics.actualBoundingBoxAscent);
  ctx.restore();
}

export async function atlas(tokens: number, inkSeed: number, compact: boolean) {
  const joined = await document.fonts.load("18px Powerline", "\uE0B0");
  if (!joined.length) throw Error("The Powerline font is unavailable");
  const cell = Math.round(canvas(1, 1).measureText("0000000000").width / 10);
  const art = artwork(tokens, cell, compact);
  const { width, height } = art;
  const base = canvas(width, height * 2), ink = canvas(width, height * 2);
  for (const face of art.faces) {
    for (const section of face) for (const glyph of section.glyphs) paper(base, glyph);
    base.translate(0, height);
  }
  const mask = base.getImageData(0, 0, width * density, height * density);
  // [LAW:one-source-of-truth] Weigh the bare sheet, never a letter. A notch
  // has no mass. Changing even all the glyphs cannot affect an impulse.
  function area({ x, y, w, h }: Rect) {
    let sum = 0;
    for (let j = y * density; j < (y + h) * density; j++)
      for (let i = x * density; i < (x + w) * density; i++)
        sum += mask.data[(mask.width * j + i) * 4 + 3]!;
    return sum / (255 * density ** 2);
  }
  const lettering = (data: typeof art) => data.faces.map((sections) =>
    sections.map((section) => letters(section, inkSeed)));
  let labels = lettering(art);
  const previous = new Map<number, string>();
  function paint({ clocks }: Frame) {
    let dirty = false;
    for (const [side, sections] of labels.entries()) {
      for (const [index, section] of sections.entries()) {
        const age = clocks[side]![index];
        const text = age !== undefined
          ? section.at(age) : section.glyphs.map((g) => g.text);
        const value = text.join("");
        const id = side * sections.length + index;
        if (previous.get(id) === value) continue;
        previous.set(id, value);
        dirty = true;
        for (const [i, g] of section.glyphs.entries()) {
          const { x, y, w, h } = g.box;
          const top = y + side * height;
          ink.clearRect(x, top, w, h);
          ink.fillStyle = g.foreground;
          ink.fillText(text[i]!, x + w / 2, top + h / 2 + 1, w);
        }
      }
    }
    return dirty;
  }
  return {
    ...art, area, paint, paper: base.canvas, ink: ink.canvas,
    setReading(value: number) {
      const next = artwork(value, cell, compact);
      if (JSON.stringify(next.spans) !== JSON.stringify(art.spans))
        throw Error("A token reading changed the fitted footprint");
      labels = lettering(next);
    },
  };
}

export type Atlas = Awaited<ReturnType<typeof atlas>>;
