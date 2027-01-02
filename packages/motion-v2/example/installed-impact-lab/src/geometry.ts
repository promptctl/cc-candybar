import { Region, subtractRegions, type Point } from "@promptctl/candymotion";

// [LAW:domain-language] All marks in a drawing share its material frame.
export const stock = Symbol("Impact Lab drawing");
export type Mark = Point<typeof stock>;
export type XY = Readonly<{ x: number; y: number }>;
export const mark = (x: number, y: number): Mark => ({ frame: stock, x, y });

// Keep the exact intersection carried by a point on a fractured edge.
export function asMark(at: XY | Mark): Mark {
  return "frame" in at ? at : mark(at.x, at.y);
}

export function rectangle(x: number, y: number, width: number, height: number) {
  return [
    mark(x, y),
    mark(x + width, y),
    mark(x + width, y + height),
    mark(x, y + height),
  ];
}

export function drawing(
  outline: readonly XY[],
  holes: ReadonlyArray<readonly XY[]> = [],
) {
  return new Region(
    stock,
    [outline, ...holes].map((loop) => loop.map(({ x, y }) => mark(x, y))),
  );
}

export function pane(punched = false) {
  const sheet = new Region(stock, [rectangle(0, 0, 4, 2)]);
  return punched
    ? subtractRegions(sheet, new Region(stock, [rectangle(0.5, 0.75, 1, 0.5)]))!
        .region
    : sheet;
}
