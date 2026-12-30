import { cellLen } from "@promptctl/rich-js";
import { MotionError, type Vec } from "./contract.js";
import { rectangle } from "./geometry.js";
import { inkContext, lettering, type GlyphSlot, type Sheet } from "./ink.js";
import type { ButtonInk } from "./button.js";

export interface Patch {
  node: HTMLButtonElement;
  originPx: Vec;
  sizePx: Vec;
  drawing: ButtonInk;
  index: number;
}

// [LAW:one-source-of-truth] The footprint is the union of occupied spans.
// Splitting a span to change font, action or ink cannot introduce a cut.
function footprint(patches: readonly Patch[], [x, y]: Vec) {
  const spans: Array<{ left: number; top: number; right: number; h: number }> =
    [];
  for (const {
    originPx: [left, top],
    sizePx: [w, h],
  } of patches) {
    const last = spans.at(-1);
    if (last && last.top === top && last.h === h && last.right === left)
      last.right = left + w;
    else spans.push({ left, top, right: left + w, h });
  }
  return spans.flatMap(({ left, top, right, h }) =>
    rectangle(left - x, top - y, right - left, h),
  );
}

export function composeButtons(patches: readonly Patch[]) {
  const first = patches[0]!;
  const originPx: Vec = [
    Math.min(...patches.map((p) => p.originPx[0])),
    Math.min(...patches.map((p) => p.originPx[1])),
  ];
  const [x, y] = originPx;
  const w = Math.max(...patches.map((p) => p.originPx[0] + p.sizePx[0])) - x;
  const h = Math.max(...patches.map((p) => p.originPx[1] + p.sizePx[1])) - y;

  function raster(paper: boolean) {
    const layer = ({ drawing }: Patch) =>
      paper ? drawing.letters!.paper : drawing.ink;
    if (patches.length === 1) return layer(first);
    const canvas = first.node.ownerDocument.createElement("canvas");
    canvas.width = Math.ceil(w * 2);
    canvas.height = Math.ceil(h * 2);
    const ctx = inkContext(canvas);
    if (!ctx) throw new MotionError("Cannot draw a button sheet");
    // Round shared edges once in device pixels. Fractional adjacent
    // drawImage rectangles can otherwise leave transparent seams.
    const px = (a: number) => Math.round(((a - x) * canvas.width) / w);
    const py = (a: number) => Math.round(((a - y) * canvas.height) / h);
    for (const patch of patches) {
      const {
        originPx: [l, t],
        sizePx: [width, height],
      } = patch;
      ctx.drawImage(
        layer(patch),
        px(l),
        py(t),
        px(l + width) - px(l),
        py(t + height) - py(t),
      );
    }
    return canvas;
  }

  function letters() {
    const run = first.drawing.letters?.run;
    if (!run) return;
    // One lettering occurrence traverses all the fonts on this sheet.
    const slots: GlyphSlot[] = [];
    let row = -1,
      col = 0,
      previousTop: number | undefined;
    for (const {
      originPx: [left, top],
      drawing,
    } of patches) {
      if (previousTop !== top) {
        previousTop = top;
        row++;
        col = 0;
      }
      for (const slot of drawing.letters!.slots) {
        slots.push({
          ...slot,
          row: row + slot.row,
          col: col + slot.col,
          x: slot.x + left - x,
          y: slot.y + top - y,
        });
      }
      const last = drawing.letters!.slots.at(-1);
      if (last) col += last.col + cellLen(last.glyph);
    }
    return lettering(run, slots, raster(true));
  }

  const sheet: Sheet = {
    originPx,
    sizePx: [w, h],
    triangles: footprint(patches, originPx),
    ink: raster(false),
    lettering: letters(),
  };
  function locate([u, v]: Vec) {
    const left = x + u * w,
      top = y + v * h;
    for (const {
      originPx: [l, t],
      sizePx: [width, height],
      node,
      index,
    } of patches) {
      if (
        left >= l &&
        (left < l + width || (u === 1 && l + width === x + w)) &&
        top >= t &&
        (top < t + height || (v === 1 && t + height === y + h))
      )
        return { node, index, u: (left - l) / width };
    }
    return undefined;
  }
  return { sheet, locate, patches };
}
