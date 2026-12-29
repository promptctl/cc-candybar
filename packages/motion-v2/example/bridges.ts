import {
  bonded,
  connectedRegions,
  dividePlate,
  locate,
  centroid,
  type Bonded,
  type RegionId,
} from "@promptctl/candymotion";
import { plate, at } from "./plate.js";

function refused(f: () => unknown) {
  try {
    f();
  } catch (e) {
    if (e instanceof RangeError) return;
    throw e;
  }
  throw Error("expected refusal");
}

function expect(stock: Bonded, ...parts: RegionId[][]) {
  const answer = connectedRegions(stock);
  if (
    answer.length !== parts.length ||
    !parts.every((group) =>
      answer.some(
        (found) =>
          found.length === group.length &&
          group.every((id) => found.includes(id)),
      ),
    )
  )
    throw Error("wrong region members");
}

const halves = dividePlate(plate, at(2, 0), at(2, 4)).parts;
const { region: left, id: a } = halves.find((p) => centroid(p.region).x < 2)!;
const { region: right, id: b } = halves.find((p) => p.id !== a)!;
const quarters = dividePlate(right, at(0, 2), at(4, 2)).parts;
const { region: top, id: above } = quarters.find(
  (p) => centroid(p.region).y > 2,
)!;
const { region: bottom, id: c } = quarters.find((p) => p.id !== above)!;
const upper = Symbol("bridge"),
  lower = Symbol("bridge");

refused(() => {
  // @ts-expect-error JavaScript must supply a bond name too
  bonded([a, b], [{ a, b }]);
});
refused(() => {
  // @ts-expect-error packed offsets are not material identities
  bonded([NaN, b], [{ key: upper, a: NaN, b: NaN }]);
});

for (const reverse of [false, true]) {
  for (const height of [0.25, 0.75]) {
    const places = [
      { key: upper, a, b, point: at(2, 3 + height) },
      { key: lower, a, b, point: at(2, height) },
    ];
    if (reverse) places.reverse();
    for (const { point } of places)
      if (
        locate(left, point) !== "boundary" ||
        locate(right, point) !== "boundary"
      )
        throw Error("off seam");
    // Packed suppliers can yield the same row repeatedly.
    function* bridges() {
      const row = {
        key: upper,
        a,
        b,
        get tint(): never {
          throw Error("paint is unrelated");
        },
      };
      for (const p of places) {
        row.key = p.key;
        yield row;
      }
    }
    for (const first of [upper, lower]) {
      const members = reverse ? [b, a] : [a, b];
      const stock = bonded(members, bridges());
      const gone = stock.bonds.find((edge) => edge.key === first)!;
      const held = stock.bonds.find((edge) => edge.key !== first)!;
      const one = stock.without(gone.id);
      const free = one.without(held.id);
      if (
        stock.bonds.length !== 2 ||
        one.bonds.length !== 1 ||
        one.bonds[0] !== held ||
        free.bonds.length ||
        gone.a !== a ||
        gone.b !== b ||
        held.id === gone.id
      )
        throw Error("lost a bridge");
      expect(stock, [a, b]);
      expect(one, [a, b]);
      expect(free, [a], [b]);
      expect(stock.without(gone.id, held.id), [a], [b]);
      refused(() => one.without(gone.id));
      refused(() => stock.without(gone.id, gone.id));
      refused(() => bonded(members, bridges()).without(held.id));
      refused(() => bonded(members, [gone, gone]));
      refused(() => bonded(members, [{ key: lower, a, b: c }]));
      refused(() => bonded(members, [{ key: lower, a, b: a }]));
      // @ts-expect-error a material region cannot address a bond
      refused(() => stock.without(a));
      // @ts-expect-error a description is not an admitted bond
      refused(() => stock.without(upper));
    }
  }
}

// A and C touch even when only A–B and B–C are joined.

for (const [l, r, point] of [
  [left, top, at(2, 3.5)],
  [top, bottom, at(3.5, 2)],
  [left, bottom, at(2, 0.5)],
] as const) {
  if (locate(l, point) !== "boundary" || locate(r, point) !== "boundary")
    throw Error("expected touching pieces");
}
for (const reverse of [false, true]) {
  const middle = Symbol("joint");
  const b = above;
  const links = [
    { key: upper, a, b },
    { key: middle, a: b, b: c },
  ];
  const regions = reverse ? [c, a, b] : [a, b, c];
  if (reverse) links.reverse();
  const chain = bonded(regions, links);
  const id = (k: symbol) => chain.bonds.find((edge) => edge.key === k)!.id;
  expect(chain, [a, b, c]);
  expect(chain.without(id(upper)), [a], [b, c]);
  expect(chain.without(id(middle)), [a, b], [c]);
  const parallel = bonded(regions, [...links, { key: lower, a: b, b: a }]);
  for (const edge of parallel.bonds) {
    const next = parallel.without(edge.id);
    if (edge.key === middle) expect(next, [a, b], [c]);
    else expect(next, [a, b, c]);
  }
}
