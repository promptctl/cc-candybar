import type { Control, ControlContent } from "./inputs.js";

export type Point = Readonly<{ x: number; y: number }>;
export type Box = Point & Readonly<{ width: number; height: number }>;
export type Run = Box & Readonly<{ text: string }>;
export type Entry = Readonly<{ control: Control; content: ControlContent }>;
export type Slot = Readonly<{
  center: Point;
  spans: readonly Run[];
}>;
export type Presence = "visible" | "hidden" | "exiting";
export type Fit = Readonly<{
  // Every member has an entry. No spans means hidden. A missing entry
  // is an invalid fit, and a measurement failure throws.
  /** Physical width and height in metres for fields that occupy this view. */
  extent: Point;
  slots: ReadonlyMap<Control, Slot | undefined>;
  owns(control: Control, point: Point): boolean;
  validUntil: number;
}>;

export type SlotFit = Omit<Fit, "extent">;

// [LAW:one-source-of-truth] The area centroid is the body origin. Both
// fitted ink and contact shapes keep their offsets, even across rows.
export function slot(spans: readonly Run[]): Slot | undefined {
  if (!spans.length) return undefined;
  let x = 0,
    y = 0,
    total = 0;
  for (const span of spans) {
    const area = span.width * span.height;
    if (!(span.width > 0 && span.height > 0))
      throw new RangeError("Empty fitted span");
    x += (span.x + span.width / 2) * area;
    y += (span.y + span.height / 2) * area;
    total += area;
  }
  if (!Number.isFinite(x + y + total))
    throw new RangeError("Invalid fitted geometry");
  return { center: { x: x / total, y: y / total }, spans };
}

// [LAW:one-source-of-truth] The hard surface and its visible face share
// the same offsets in the body's frame, including holes between runs.
export function localBoxes({ spans, center }: Slot): Box[] {
  return spans.map((b) => ({
    ...metres(difference(b, center)),
    width: b.width / pixelsPerMetre,
    height: b.height / pixelsPerMetre,
  }));
}

export function bounds(spans: readonly Box[]): Box {
  const x = Math.min(...spans.map((b) => b.x)),
    y = Math.min(...spans.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...spans.map((b) => b.x + b.width)) - x,
    height: Math.max(...spans.map((b) => b.y + b.height)) - y,
  };
}

export function contains(b: Box, p: Point) {
  return (
    p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height
  );
}

export const pixelsPerMetre = 480;
export const scale = (p: Point, factor: number): Point => ({
  x: p.x * factor,
  y: p.y * factor,
});
export const metres = (pixels: Point) => scale(pixels, 1 / pixelsPerMetre);
export const add = (a: Point, b: Point): Point => ({
  x: a.x + b.x,
  y: a.y + b.y,
});
export const difference = (a: Point, b: Point): Point => ({
  x: a.x - b.x,
  y: a.y - b.y,
});
export const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
export function rotate(p: Point, angle: number): Point {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return { x: c * p.x - s * p.y, y: s * p.x + c * p.y };
}
// [LAW:single-enforcer] The centroid is the only displacement a rigid
// translation can explain. Anything else changes the local contact shapes.
export function geometryChange(a: Slot, b: Slot) {
  const dx = b.center.x - a.center.x,
    dy = b.center.y - a.center.y;
  if (
    a.spans.length !== b.spans.length ||
    a.spans.some((old, i) => {
      const run = b.spans[i]!;
      return (
        old.width !== run.width ||
        old.height !== run.height ||
        // Allow sub-nanopixel roundoff in centroid subtraction.
        Math.abs(old.x + dx - run.x) > 1e-9 ||
        Math.abs(old.y + dy - run.y) > 1e-9
      );
    })
  )
    return "shape";
  return dx || dy ? "translation" : "none";
}
