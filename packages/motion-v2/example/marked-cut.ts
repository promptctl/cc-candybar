import {
  type Region,
  captureSurfacePoint,
  cut,
  mapCut,
  type Point,
  type SurfacePoint,
} from "@promptctl/candymotion";

import { hollowPlate } from "./plate.js";

interface Marked<S extends symbol> {
  readonly region: Region<S>;
  readonly mark: Point<S>;
  readonly drawing: SurfacePoint<symbol>;
  readonly ink: string;
}

// [LAW:one-source-of-truth] The chosen face determines both the solid and the source of its ink.
export function markedCut<S extends symbol>(
  blank: Region<S>,
  line: readonly [Point<NoInfer<S>>, Point<NoInfer<S>>],
  spot: SurfacePoint<NoInfer<S>>,
  sample: (at: SurfacePoint<NoInfer<S>>) => string,
  shift: number,
): Marked<S> {
  const print = Symbol("print");
  const map = mapCut(spot.face, print, cut(blank, ...line), () => ({
    frame: print,
    x: shift,
    y: 0,
  }));
  const found = map.survivors(spot);
  if (found.kind !== "unique")
    throw new Error("The mark must belong to one piece");
  const drawing = captureSurfacePoint(found.value);
  const piece = map.pieceFor(drawing.face);
  const original = map.sourceAt(drawing);
  if (!piece || !original || original === "new surface")
    throw new Error("Expected inherited ink");
  const mark = captureSurfacePoint(original).local;
  return { region: piece.region, mark, drawing, ink: sample(original) };
}

export function ring(
  colour = "#ff7754",
  { x = 3.5, shift = 10 } = {},
): Marked<symbol> {
  const sheet = Symbol("sheet");
  const { plate, at: p, mark } = hollowPlate(sheet);
  const spot = mark(x, 2);
  return markedCut(
    plate,
    [p(2, 0), p(2, 4)],
    spot,
    (at) => {
      if (
        at.face.id !== spot.face.id ||
        at.local.x !== spot.local.x ||
        at.local.y !== spot.local.y
      )
        throw Error("No ink at the sampled location");
      return colour;
    },
    shift,
  );
}
