import type { SurfacePoint } from "@promptctl/candymotion";
import { lettering } from "./lettering.js";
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
  const mapping = partition(order);
  const paint = lettering(mapping, capture, "red");
  if (paint.accent !== accent || paint.text !== "A\u0301")
    throw Error("cluster");
  const displayed = (part: typeof left, dx: number, x: number, y: number) => {
    const point = part.at(x - dx, y);
    return point && paint.sample(point);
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
  const blue = lettering(mapping, capture, "blue");
  if (
    paint.sample(edge) !== "red" ||
    blue.sample(edge) !== "blue" ||
    blue.sample(seam) !== "ink at 2,0.5" ||
    paint.sample(seam) !== blue.sample(seam)
  )
    throw Error("edge appearance");
  live = { text: "B", accent: { outline: [] }, ink: () => "reshaped" };
  if (
    lettering(mapping, live, "red").sample(seam) !== "reshaped" ||
    displayed(right, 10, 13.5, 2) !== "ink at 3.5,2"
  )
    throw Error("captured ink");

  const sheetAt = (x: number, y: number) =>
    ({ shape: sheet, anchor: original(x, y) }) as const;
  for (const [x, part] of [
    [3.5, right],
    [0.5, left],
  ] as const) {
    const moved = cut(sheetAt(x, 2), pieces, mapping);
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
    cut(onCut, pieces, mapping) !== onCut ||
    cut(onCut, pieces, mapping, Symbol()) !== onCut
  )
    throw Error("unresolved choice");
  const selected = cut(onCut, pieces, mapping, right.face.id);
  if (selected.shape !== pieces || selected.anchor?.face.id !== right.face.id)
    throw Error("right support");
  const missing = sheetAt(2, 2);
  if (
    mapping.survivors(missing.anchor).kind !== "missing" ||
    cut(missing, pieces, mapping) !== missing
  )
    throw Error("no match");
  const released = cut(missing, pieces, mapping, "release");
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
  // @ts-expect-error A second backward query must take the first one's source representation.
  map.sourceAt(old);
  // @ts-expect-error An anchor cannot be inferred from the old body alone.
  cut({ shape: sheet }, pieces, map);
  // @ts-expect-error The backward mapping cannot resolve an attachment.
  cut({ shape: sheet, anchor: old }, pieces, { sourceAt: map.sourceAt });
  // @ts-expect-error The forward mapping cannot recover ink.
  lettering({ survivors: map.survivors }, capture, "red");
}
