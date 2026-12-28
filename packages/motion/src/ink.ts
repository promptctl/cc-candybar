import {
  EASES,
  backspace as removeLetters,
  scramble as resolve,
  scrambleOut as erase,
  type GlyphCell,
  type GlyphTransition,
} from "@promptctl/rich-js";
import * as z from "zod/mini";
import { MotionError, type Vec } from "./contract.js";
import type { Bounds, MaterialSample } from "./geometry.js";
import { unitsPerSecond } from "./time.js";
import { admit } from "./values.js";

const settings = z.strictObject({
  seconds: z.optional(z.number().check(z.positive())),
  speed: z.optional(z.number().check(z.positive())),
  seed: z.optional(z.number()),
});

export type ScrambleOptions = z.input<typeof settings>;

const effect = Symbol("glyph transition");

/** One occurrence. Keep the value across refits to keep its progress. */
export interface Ink {
  readonly [effect]: GlyphTransition;
  readonly speed: number;
  readonly direction: "in" | "out";
}

function run(direction: Ink["direction"], options: ScrambleOptions): Ink {
  const {
    seconds = 1,
    speed = 1,
    seed = 0,
  } = admit(settings, options, "Scramble");
  const create = direction === "in" ? resolve : erase;
  return Object.freeze({
    [effect]: create({ seconds, ease: EASES.linear }, seed),
    speed,
    direction,
  });
}

export function scramble(options: ScrambleOptions = {}): Ink {
  return run("in", options);
}

export function backspace(options: Omit<ScrambleOptions, "seed"> = {}): Ink {
  const { seconds = 1, speed = 1 } = admit(settings, options, "Backspace");
  return Object.freeze({
    [effect]: removeLetters({ seconds, ease: EASES.linear }),
    direction: "out",
    speed,
  });
}

export function scrambleOut(options: ScrambleOptions = {}): Ink {
  return run("out", options);
}

// [LAW:one-source-of-truth] Both adapters supply the fitted advance and
// baseline. Substitutions never ask the host to lay out different text.
export interface GlyphSlot {
  readonly glyph: string;
  readonly row: number;
  readonly col: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly font: string;
  readonly foreground: string;
}

// A sheet can outlive the control that drew it. Keep the pixels, not
// the browser's backing surface or a live link to the next repaint.
export function raster(ctx: CanvasRenderingContext2D) {
  const { width, height } = ctx.canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  return { width, height, data: new Uint8Array(data.buffer) };
}
export type Raster = ReturnType<typeof raster>;

// A glyph can paint beyond its advance. Start from the bare background,
// including joins and focus, so no stroke from an old glyph survives.
export function copyCanvas(base: HTMLCanvasElement) {
  const image = base.ownerDocument.createElement("canvas");
  image.width = base.width;
  image.height = base.height;
  const ctx = image.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new MotionError("Cannot draw glyphs");
  ctx.drawImage(base, 0, 0);
  return ctx;
}

function substitute(
  paper: HTMLCanvasElement,
  [w, h]: Vec,
  cells: readonly GlyphSlot[],
  text: readonly string[],
) {
  const ctx = copyCanvas(paper);
  ctx.scale(paper.width / w, paper.height / h);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const [i, cell] of cells.entries()) {
    if (!text[i]) continue;
    const { x, y, width, height } = cell;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
    ctx.fillStyle = cell.foreground;
    ctx.font = cell.font;
    ctx.fillText(text[i]!, x + width / 2, y + height / 2, width);
    ctx.restore();
  }
  return raster(ctx);
}

// [LAW:decomposition] A retiring sheet can keep its ink and geometry
// without retaining the application, its original control or its action.
export interface Sheet extends Bounds {
  readonly ink: Raster;
  readonly lettering?: Lettering;
}

export type Image<K> = MaterialSample<K, Sheet>;

export interface Lettering {
  readonly run: Ink;
  readonly start: number;
  at(sheet: Sheet, elapsed: number): Impression;
}

interface Impression {
  readonly sheet: Sheet;
  readonly state: "running" | "blank" | "resolved";
}

export function lettering(
  run: Ink,
  slots: readonly GlyphSlot[],
  paper: HTMLCanvasElement,
): Lettering {
  const cells: GlyphCell[] = slots.map(({ glyph, row, col }, index) => ({
    glyph,
    row,
    col,
    index,
    seed: (index + 0.5) / slots.length,
    anchor: undefined,
    boxFrame: undefined,
  }));
  const transition = run[effect];
  const animation = transition.effect({ cells, asciiOnly: false });
  // Only the last substitution is cached. Earlier images live exactly as
  // long as a camera, a detached piece or a checkpoint still needs them.
  let last:
    | {
        text: string[];
        on: WeakMap<Sheet, Sheet>;
        raster(): Raster;
      }
    | undefined;
  return {
    run,
    start: 0,
    at(sheet, elapsed) {
      const t = elapsed * run.speed;
      const done = transition.done(t);
      if (done && run.direction === "in") {
        last = undefined;
        return { sheet, state: "resolved" };
      }
      const text = cells.map(animation.at(t));
      if (!last || text.some((glyph, i) => glyph !== last!.text[i])) {
        const { sizePx, ink } = sheet;
        const original = text.every((glyph, i) => glyph === slots[i]!.glyph);
        // [LAW:effects-at-boundaries] Freezing the text in a solver step
        // or a fork needs no canvas work. Rasterize on first presentation.
        let image: Raster | undefined;
        last = {
          text,
          on: new WeakMap(),
          raster: original
            ? () => ink
            : () => (image ??= substitute(paper, sizePx, slots, text)),
        };
      }
      // A position-only refit shares the raster, never the old placement.
      // Chips released from this placement share a single drawing layer.
      let frozen = last.on.get(sheet);
      if (!frozen) {
        const { sizePx, originPx, extent, triangles } = sheet;
        const { raster } = last;
        frozen = {
          sizePx,
          originPx,
          extent,
          triangles,
          get ink() {
            return raster();
          },
        };
        last.on.set(sheet, frozen);
      }
      return { sheet: frozen, state: done ? "blank" : "running" };
    },
  };
}

function impression(sheet: Sheet, now: number) {
  const letters = sheet.lettering;
  return letters?.at(sheet, (now - letters.start) / unitsPerSecond);
}

export const inkTimeline = {
  fit(sheet: Sheet, prior: Sheet | undefined, now: number): Sheet {
    const letters = sheet.lettering;
    if (!letters) return sheet;
    const previous = prior?.lettering;
    const start = previous?.run === letters.run ? previous.start : now;
    return { ...sheet, lettering: { ...letters, start } };
  },
  freeze(sheet: Sheet, now: number): Sheet {
    return impression(sheet, now)?.sheet ?? sheet;
  },
};

// [LAW:single-enforcer] Produce one image and one eligibility decision for
// all the pieces and all the cameras observing this world sample.
export function presentInk<K>(materials: Array<Image<K>>, now: number) {
  let running = false;
  for (const [i, material] of materials.entries()) {
    if (!material.fragments.length) continue;
    const sampled = impression(material.sheet, now);
    if (!sampled || sampled.state === "resolved") continue;
    running ||= sampled.state === "running";
    materials[i] = { ...material, sheet: sampled.sheet, legible: false };
  }
  return running;
}
