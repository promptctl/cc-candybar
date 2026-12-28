import { translatedPartition, type Face, type FacePatch } from "./geometry.js";
import type { Operation, Point } from "./description.js";

export interface Region {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface CutFace<R extends symbol> {
  readonly face: Face<R>;
  readonly bounds: Region;
  readonly area: number;
  /** One point on the surviving material, even when the centre was cut away. */
  readonly anchor: Point<R>;
}

export type Slice = { readonly axis: "x" | "y"; readonly offset: number };

// Coverage is a horizontal interval in sheet coordinates, one per unit
// row. Read each row once so a provider can reuse the same cursor.
export function partitionSheet<S extends symbol, R extends symbol>(
  source: Face<S>,
  representation: R,
  bounds: Region,
  coverage: Operation<
    number,
    { readonly left: number; readonly right: number }
  >,
  cut: Operation<Region, Slice | undefined>,
) {
  if (!Number.isInteger(bounds.h) || bounds.h < 1 || !(bounds.w > 0))
    throw RangeError("Expected a sheet of positive width and whole rows");
  const spans = Array.from({ length: bounds.h }, (_, i) => ({
    ...coverage(bounds.y + i),
  }));
  const faces: CutFace<R>[] = [];
  const patches = new Map<symbol, FacePatch<S, R>>();
  for (const box of divide(bounds, cut)) {
    const { x, y, w, h } = box;
    let area = 0;
    let anchor: CutFace<R>["anchor"] | undefined;
    for (let i = 0; i < h; i++) {
      const row = spans[y - bounds.y + i]!;
      const start = Math.max(x, row.left);
      const end = Math.min(x + w, row.right);
      if (end <= start) continue;
      area += end - start;
      anchor ??= {
        frame: representation,
        x: (start + end) / 2 - x,
        y: i + 0.5,
      };
    }
    if (!anchor) continue;
    const id = Symbol("face");
    faces.push({
      face: { domain: "face", representation, id },
      bounds: box,
      area,
      anchor,
    });
    patches.set(id, {
      origin: { face: source, local: { frame: source.representation, x, y } },
      covers(point) {
        if (point.x < 0 || point.x > w || point.y < 0 || point.y > h)
          return false;
        const row = spans[y - bounds.y + Math.min(h - 1, Math.floor(point.y))]!;
        return row.left <= x + point.x && x + point.x <= row.right;
      },
    });
  }
  return {
    faces,
    partition: translatedPartition(
      source.representation,
      representation,
      patches,
    ),
  };
}

function* divide(bounds: Region, cut: Operation<Region, Slice | undefined>) {
  const pending = [{ ...bounds }];
  while (pending.length) {
    const box = pending.pop()!;
    const { x, y, w, h } = box;
    const split = cut(box);
    if (split) {
      const { axis, offset } = split;
      const across = axis === "x";
      if (
        !(offset > 0 && offset < (across ? w : h)) ||
        (!across && !Number.isInteger(offset))
      )
        throw RangeError(
          "A cut must divide the interior and preserve whole rows",
        );
      if (across)
        pending.push(
          { x: x + offset, y, w: w - offset, h },
          { x, y, w: offset, h },
        );
      else
        pending.push(
          { x, y: y + offset, w, h: h - offset },
          { x, y, w, h: offset },
        );
      continue;
    }
    yield box;
  }
}
