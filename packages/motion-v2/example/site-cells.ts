import {
  area,
  locate,
  partitionAtSites,
  Region,
  translatedPartition,
} from "@promptctl/candymotion";
import { at, sheet, front, mark } from "./plate.js";
function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}
const left = Symbol(),
  right = Symbol();
const box = (x: number, y: number, w: number, h: number) => [
  at(x, y),
  at(x + w, y),
  at(x + w, y + h),
  at(x, y + h),
];
const stock = box(0, 0, 4, 2);
for (const shift of [0, 2 ** 54]) {
  const translation = translatedPartition(
    sheet,
    sheet,
    new Map([[front.id, { origin: mark(shift, shift), covers: () => true }]]),
  );
  const place = (local: ReturnType<typeof at>) => {
    const original = translation.sourceAt({ face: front, local });
    check(original && original !== "new surface", "missing material");
    return original.local;
  };
  const sheetAt = new Region(sheet, [stock.map(place)]);
  for (const x of [1, 2])
    for (const reverse of [false, true]) {
      const pair = [
        { id: left, at: place(at(x, 1)) },
        { id: right, at: place(at(3, 1)) },
      ];
      const layout = partitionAtSites(sheetAt, reverse ? pair.reverse() : pair);
      const division = layout.division;
      check(division && division.seams.length === 1, "missing shared wall");
      check(layout.owners(place(at((x + 3) / 2, 1))).length === 2, "lost tie");
      for (const { site, parts, inherited } of layout.cells) {
        check(
          inherited.length === 3 &&
            parts.length === 1 &&
            parts[0]!.newEdges.length === 1,
          "incorrect source rim",
        );
        const piece = parts[0]!.region;
        check(
          area(piece) === (site.id === left ? x + 3 : 5 - x),
          "rounded area",
        );
        check(
          division.parts.some((p) => p.id === division.idOf(piece)),
          "lost piece identity",
        );
        for (let i = 0; i <= 32; ++i) {
          const u = i / 8;
          const expected =
            site.id === left
              ? (u - x) ** 2 <= (u - 3) ** 2
              : (u - 3) ** 2 <= (u - x) ** 2;
          const point = place(at(u, 1));
          const side = locate(piece, point);
          check(
            (side === "material" || side === "boundary") === expected &&
              layout.owners(point).includes(site.id) === expected,
            "wrong nearest cell",
          );
        }
      }
    }
}
const islands = new Region(sheet, [
  stock,
  box(1.75, 0.5, 0.5, 1),
  box(5, 0, 1, 1),
]);
const cuts = partitionAtSites(islands, [
  { id: left, at: at(1, 1) },
  { id: right, at: at(3, 1) },
]);
check(
  cuts.cells
    .map((c) => c.parts.reduce((s, p) => s + area(p.region), 0))
    .join() === "3.75,4.75" && cuts.division?.parts.length === 3,
  "lost island",
);
check(
  !cuts.owners(at(2, 1)).length &&
    cuts.division.seams
      .map((e) => [e.start.y, e.end.y].sort().join())
      .sort()
      .join(";") === "0,0.5;1.5,2",
  "hole filled",
);
const notch = new Region(sheet, [
  [at(0, 0), at(4, 0), at(4, 4), at(2, 2), at(0, 4)],
]);
const tips = partitionAtSites(notch, [
  { id: left, at: at(1, 1) },
  { id: right, at: at(1, 3) },
]);
check(
  tips.division?.parts
    .map((p) => area(p.region))
    .sort()
    .join() === "2,2,8" && tips.division.seams.length === 2,
  "joined tips",
);
const triple = partitionAtSites(
  new Region(sheet, [box(0, 0, 4, 4)]),
  [at(1, 1), at(3, 1), at(2, 3)].map((at) => ({ id: Symbol(), at })),
);
check(
  triple.owners(at(2, 1.75)).length === 3 &&
    triple.division?.seams.length === 3,
  "lost junction",
);
for (const x of [0, 2 ** 54]) {
  let rejected = false;
  try {
    partitionAtSites(islands, [
      { id: left, at: at(x + 1, 1) },
      { id: right, at: at(x + (x ? 2 : 1), 1) },
    ]);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    rejected = true;
  }
  check(rejected, "merged distinct stock sites");
}

// A packed provider reuses its cursor. Capture each site before advancing.
const keys = [Symbol(), Symbol(), Symbol(), Symbol()];
const packed = new Float64Array([1, 1, 3, 1, 1, 3, 3, 3]);
function* cursor() {
  const row = { id: keys[0]!, at: at(0, 0) };
  for (let i = keys.length - 1; i >= 0; --i) {
    row.id = keys[i]!;
    row.at = at(packed[i * 2]!, packed[i * 2 + 1]!);
    yield row;
  }
}
const quarters = partitionAtSites(
  new Region(sheet, [box(0, 0, 4, 4)]),
  cursor(),
);
check(
  quarters.owners(at(2, 2)).length === 4 &&
    quarters.division?.seams.length === 4,
  "lost four-way junction",
);
for (const seam of quarters.division.seams) {
  const walls = quarters.division.parts.flatMap((p) =>
    p.newEdges.map((w) => ({ ...w, id: p.id })),
  );
  const same = (p: ReturnType<typeof at>, q: ReturnType<typeof at>) =>
    p.x === q.x && p.y === q.y;
  check(
    walls.some(
      (w) =>
        w.id === seam.a && same(w.start, seam.start) && same(w.end, seam.end),
    ) &&
      walls.some(
        (w) =>
          w.id === seam.b && same(w.start, seam.end) && same(w.end, seam.start),
      ),
    "seam owner or direction lost",
  );
}

const outside = partitionAtSites(new Region(sheet, [stock]), [
  { id: left, at: at(1, 1) },
  { id: right, at: at(100, 1) },
]);
check(
  !outside.division && !outside.cells[1]!.parts.length,
  "empty cell invented a division",
);
