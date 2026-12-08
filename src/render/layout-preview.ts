// [LAW:one-source-of-truth] `{{ layoutPreview }}` — the arrangement the bar is
// in, drawn small (brandon-theme-picker-bgw.x2m): one line per row of the
// active preset's layout, each segment a labelled block in the tint its place
// in that layout deals it, under the preset control.
//
// Nothing here chooses a segment, a row or a colour. The rows are
// `layoutRows` of the compiled tree the render is walking, under the walk's
// own visibility (`RenderBinding.layout`, published by drawDsl); each block
// wears `decorationFor` of the segment's bar address under the render's
// decor — the function the walk colours every closed cell with, its tint and
// the text paired with it — on the palette that segment renders in.
// An authored `bg:` is not what a block wears: it states a fact about live
// data (a threshold, an alert), not about where the segment sits.
//
// [LAW:one-way-deps] Lives in render/, injected into the engine as data by
// registerDslConfig; the generic engine never imports it.

import { RichText } from "@promptctl/rich-js";
import type { ColorDepth } from "@promptctl/rich-js";
import type { FuncMap } from "@promptctl/go-template-js";
import { decorationFor, wornRegion, type Decor } from "../themes/decor.js";
import {
  renderLayout,
  renderLook,
  type ActionRuntime,
  type PreviewRows,
} from "./action.js";
import type { ActiveSegmentRef } from "./active-segment.js";
import { decoratedCell } from "./band-style.js";
import { cellWidth, ledRowBudget } from "./picker.js";

// What a block says: the segment's own name, less any namespace — the door is
// `candybar.menu`, and "menu" is what it is.
export const blockLabel = (name: string): string =>
  name.slice(name.lastIndexOf(".") + 1);

// A block's label cut to `most` columns by the cell-aware truncation every
// sized cell uses, the cut marked so a clipped name never reads as a whole one.
const clippedLabel = (name: string, most: number): string => {
  let label = new RichText(blockLabel(name));
  label = label.truncate(most, { marker: "…" });
  return label.plain;
};

// [LAW:dataflow-not-control-flow] Scaling is ONE number for the whole preview —
// the longest a label may be — so every row is cut alike and blocks stay
// comparable across rows: the largest length at which every row fits, down to
// one column. A row too long even then keeps its blocks in order while they fit.
// Each label is measured once; a row's width at `most` is then arithmetic —
// every block is its label with one space either side, touching its neighbours
// like bar cells.
export function labelBudget(rows: PreviewRows, available: number): number {
  const widths = rows.map((row) =>
    row.map(({ name }) => cellWidth(blockLabel(name))),
  );
  const fits = (most: number): boolean =>
    widths.every(
      (row) =>
        row.reduce((sum, w) => sum + Math.min(w, most) + 2, 0) <= available,
    );
  let most = Math.max(1, ...widths.flat());
  while (most > 1 && !fits(most)) most -= 1;
  return most;
}

export function renderLayoutPreview(
  rows: PreviewRows,
  decor: Decor,
  drawnAt: ColorDepth,
  available: number,
): RichText {
  const most = labelBudget(rows, available);
  const lines = rows.map((row) => {
    const blocks: RichText[] = [];
    let width = 0;
    for (const { name, address, palette, wear } of row) {
      const region = wornRegion({ kind: "bar", decor, address }, wear);
      const block = new RichText(` ${clippedLabel(name, most)} `, {
        style: decoratedCell(decorationFor(palette, region, drawnAt)),
      });
      width += block.cellLength;
      if (width > available) break;
      blocks.push(block);
    }
    return blocks;
  });
  // Rows are the segment's own lines: the walk splits a segment's "\n" into
  // lines, and an open body leads each with its ✕.
  const preview = RichText.fromFragments(
    lines.flatMap((blocks, i) =>
      i === 0 ? blocks : [new RichText("\n"), ...blocks],
    ),
  );
  return preview.withFormat({ overflow: "ignore", end: "" });
}

// The function's name: a template calling it reads every gate of the layout
// it lays out, which the compile's instant fold asks (src/dsl/render.ts).
export const LAYOUT_PREVIEW = "layoutPreview";

export function layoutPreviewFuncs(
  runtime: ActionRuntime,
  activeSegment: ActiveSegmentRef,
): FuncMap {
  return {
    [LAYOUT_PREVIEW]: {
      fn: () =>
        renderLayoutPreview(
          renderLayout(runtime, "{{ layoutPreview }}"),
          renderLook(runtime, "{{ layoutPreview }}").decor,
          activeSegment.drawnAt(),
          ledRowBudget(runtime),
        ),
      argTypes: [],
      arity: { kind: "exact" },
      returnType: "T",
    },
  };
}
