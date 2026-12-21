import type { Control, ControlContent } from "./inputs.js";

export type Point = Readonly<{ x: number; y: number }>;
export type Box = Point & Readonly<{ width: number; height: number }>;
export type Run = Box & Readonly<{ text: string }>;
export type Entry = Readonly<{ control: Control; content: ControlContent }>;
export type Slot = Readonly<{
  center: Point;
  spans: readonly Box[];
  ink: readonly Run[];
}>;
export type Fit = Readonly<{
  slots: ReadonlyMap<Control, Slot | undefined>;
  owns(control: Control, point: Point): boolean;
  validUntil: number;
}>;

// [LAW:one-source-of-truth] The area centroid is the body origin. Both
// fitted ink and contact shapes keep their offsets, even across rows.
export function slot(
  spans: readonly Box[],
  ink: readonly Run[],
): Slot | undefined {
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
  return { center: { x: x / total, y: y / total }, spans, ink };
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
export const difference = (a: Point, b: Point): Point => ({
  x: a.x - b.x,
  y: a.y - b.y,
});
export function rotate(p: Point, angle: number): Point {
  const c = Math.cos(angle),
    s = Math.sin(angle);
  return { x: c * p.x - s * p.y, y: s * p.x + c * p.y };
}
export function sameGeometry(a: Slot, b: Slot) {
  return (
    a.spans.length === b.spans.length &&
    a.spans.every((box, i) => {
      const other = b.spans[i]!;
      return (
        box.x === other.x &&
        box.y === other.y &&
        box.width === other.width &&
        box.height === other.height
      );
    })
  );
}
