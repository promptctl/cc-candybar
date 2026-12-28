import type { SurfacePoint } from "@promptctl/candymotion";
import { clip } from "./lettering.js";
import { cut } from "./support.js";
import {
  left,
  right,
  original,
  partition,
  sheet,
  pieces,
  type Original,
  type Fragment,
  type Split,
} from "./ring.js";

const accent = {
  outline: [
    [2, 5],
    [3, 6],
  ],
};
let live = {
  text: "A\u0301",
  accent,
  ink: ({ local }: Original) => `ink at ${local.x},${local.y}`,
};
const capture = live;
const area = 4 * 4 - 2 * 2;
if (left.area !== 6 || right.area !== 6 || left.area + right.area !== area)
  throw Error("ring area");

for (const order of [
  [left, right],
  [right, left],
]) {
  const { sourceAt, survivors } = partition(order);
  const paint = { ...capture, ink: clip(sourceAt, capture.ink, "red") };
  if (paint.accent !== accent || paint.text !== "A\u0301")
    throw Error("cluster");
  const displayed = (part: typeof left, dx: number, x: number, y: number) => {
    const point = part.at(x - dx, y);
    return point && paint.ink(point);
  };
  if (
    displayed(left, 0, 0.5, 2) !== "ink at 0.5,2" ||
    displayed(left, 0, 3.5, 2) ||
    displayed(right, 10, 10.5, 2) ||
    displayed(left, 0, 2, 2) ||
    displayed(right, 10, 12, 2)
  )
    throw Error("coverage");
  const seam = right.at(2, 0.5);
  if (!seam) throw Error("missing seam");
  const edge = { ...seam, face: right.edge };
  const density = clip(sourceAt, (p: Original) => p.local.x * 2, 0);
  if (density(seam) !== 4 || density(edge) !== 0)
    throw Error("material density");
  const blue = clip(sourceAt, capture.ink, "blue");
  if (
    paint.ink(edge) !== "red" ||
    blue(edge) !== "blue" ||
    blue(seam) !== "ink at 2,0.5" ||
    paint.ink(seam) !== blue(seam)
  )
    throw Error("edge appearance");
  live = { text: "B", accent: { outline: [] }, ink: () => "reshaped" };
  if (
    clip(sourceAt, live.ink, "red")(seam) !== "reshaped" ||
    displayed(right, 10, 13.5, 2) !== "ink at 3.5,2"
  )
    throw Error("captured ink");

  const sheetAt = (x: number, y: number) =>
    ({ shape: sheet, anchor: original(x, y) }) as const;
  for (const [x, part] of [
    [3.5, right],
    [0.5, left],
  ] as const) {
    const moved = cut(sheetAt(x, 2), pieces, survivors);
    if (
      moved.shape !== pieces ||
      moved.anchor?.face.id !== part.face.id ||
      moved.anchor.local.x !== x ||
      moved.anchor.local.y !== 2
    )
      throw Error("unique anchor");
  }
  const onCut = sheetAt(2, 0.5);
  if (
    cut(onCut, pieces, survivors) !== onCut ||
    cut(onCut, pieces, survivors, Symbol()) !== onCut
  )
    throw Error("unresolved choice");
  const selected = cut(onCut, pieces, survivors, right.face.id);
  if (selected.shape !== pieces || selected.anchor?.face.id !== right.face.id)
    throw Error("right support");
  const missing = sheetAt(2, 2);
  if (
    survivors(missing.anchor).kind !== "missing" ||
    cut(missing, pieces, survivors) !== missing
  )
    throw Error("no match");
  const released = cut(missing, pieces, survivors, "release");
  if (released.shape !== pieces || released.anchor !== undefined)
    throw Error("release");
}

function controls(map: Split, at: Fragment, old: Original) {
  // @ts-expect-error A position alone cannot distinguish the faces at a seam.
  map.sourceAt(at.local);
  // @ts-expect-error A newly exposed edge has no inherited sample.
  capture.ink(map.sourceAt(at));
  // @ts-expect-error There may be no survivor or several.
  const unchecked: Fragment = map.survivors(old).value;
  // @ts-expect-error A face and its local coordinates share a representation.
  const crossed: SurfacePoint<typeof sheet | typeof pieces> = {
    face: old.face,
    local: at.local,
  };
  const from = map.sourceAt(at);
  if (from !== "new surface") {
    // @ts-expect-error A second query must accept the intermediate representation.
    map.sourceAt(from);
  }
  // @ts-expect-error The new support has to belong to the mapped result.
  cut({ shape: sheet, anchor: old }, sheet, map.survivors);
  // @ts-expect-error An anchor cannot be inferred from the old body alone.
  cut({ shape: sheet }, pieces, map.survivors);
  // @ts-expect-error The backward mapping cannot resolve an attachment.
  cut({ shape: sheet, anchor: old }, pieces, map.sourceAt);
  // @ts-expect-error The forward mapping cannot recover ink.
  clip(map.survivors, capture.ink, "red");
}
