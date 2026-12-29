import {
  Region,
  captureSurfacePoint,
  cut,
  mapCut,
  type Point,
  type SurfacePoint,
} from "@promptctl/candymotion";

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
  const piece = map.pieces.find((p) => p.front.id === drawing.face.id);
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
  const p = (x: number, y: number): Point<typeof sheet> => ({
    frame: sheet,
    x,
    y,
  });
  const square = (lo: number, hi: number) => [
    p(lo, lo),
    p(lo, hi),
    p(hi, hi),
    p(hi, lo),
  ];
  const face = {
    representation: sheet,
    domain: "face",
    id: Symbol("front"),
  } as const;
  const local = p(x, 2);
  return markedCut(
    new Region(sheet, [square(0, 4), square(1, 3)]),
    [p(2, 0), p(2, 4)],
    { face, local },
    (at) => {
      if (
        at.face.id !== face.id ||
        at.local.x !== local.x ||
        at.local.y !== local.y
      )
        throw Error("No ink at the sampled location");
      return colour;
    },
    shift,
  );
}
