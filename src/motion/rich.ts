import {
  FlexStrip,
  RichText,
  Segment,
  type StyledRenderable,
} from "@promptctl/rich-js";
import { localSpace } from "./coordinates.js";
import { drawingValidity } from "../render/frame-validity.js";
import {
  type Entry,
  type SlotFit,
  type Point,
  type Slot,
  slot,
} from "./geometry.js";
import type { Control } from "./inputs.js";
import { layoutHost, type Output } from "./dom.js";

interface StripEntry {
  readonly control: Control;
  readonly content: StyledRenderable;
}

// [LAW:one-source-of-truth] Take geometry, ink, holds and action anchors
// from ONE fit. An empty span list still belongs to the layout.
export function fitStrip(
  entries: readonly StripEntry[],
  host: object,
  time: number,
  cell: Point,
  width: number,
  measureHeight: (rowsHeight: number) => number,
): SlotFit {
  const validity = drawingValidity();
  const fit = FlexStrip.fit(
    entries.map(({ content }, key) => ({ key, content })),
    {
      maxWidth: Math.floor(width / cell.x),
      gap: 1,
      align: "center",
      frame: { host, time },
      ...validity.options,
    },
  );
  const rowsHeight = fit.lines.length * cell.y;
  const top = Math.max(0, (measureHeight(rowsHeight) - rowsHeight) / 2);
  const lines = fit.lines.map((row) => row.map((run) => run.segment));
  const slots = new Map<Control, Slot | undefined>();
  for (const [key, spans] of fit.spansByKey) {
    const ink = spans.map(({ row, start, end }) => ({
      x: start * cell.x,
      y: top + row * cell.y,
      width: (end - start) * cell.x,
      height: cell.y,
      text: fit.lines[row]!.filter(
        (r) => r.part.kind === "body" && r.part.key === key,
      )
        .map((r) => r.segment.text)
        .join(""),
    }));
    slots.set(entries[key]!.control, slot(ink));
  }
  return {
    slots,
    validUntil: validity.deadline(fit.segments),
    owns(control, at) {
      const x = Math.floor(at.x / cell.x),
        y = Math.floor((at.y - top) / cell.y);
      if (y < 0 || y >= lines.length || x < 0) return false;
      const part = fit.partAt(Segment.anchorAt(lines, x, y));
      return part?.kind === "body" && entries[part.key]!.control === control;
    },
  };
}

export function richStrip(root: HTMLElement, output?: Output) {
  return layoutHost(
    root,
    (space, observe) => {
      const ruler = space.ownerDocument.createElement("span");
      ruler.style.cssText =
        "position:absolute;white-space:pre;line-height:inherit;display:block";
      ruler.textContent = "0000000000";
      space.append(ruler);
      observe(ruler);
      return (entries: readonly Entry[], time: number) => {
        const local = localSpace(space.parentElement!);
        const rect = local.size(ruler.getBoundingClientRect());
        const width = local.width;
        const cell = { x: rect.width / 10, y: rect.height };
        if (!cell.x || !cell.y)
          return {
            slots: new Map(entries.map((e) => [e.control, undefined])),
            validUntil: Infinity,
            owns: () => false,
          };
        return fitStrip(
          entries.map((e) => ({
            control: e.control,
            content: new RichText(" " + e.content.label + " ", { end: "" }),
          })),
          space,
          time,
          cell,
          width,
          (height) => {
            // [LAW:one-source-of-truth] The new rows establish intrinsic
            // height before the host allocates the remaining space.
            space.style.height = height + "px";
            return localSpace(space.parentElement!).height;
          },
        );
      };
    },
    output,
  );
}
