import {
  accepted,
  createTimedWorld,
  footprintCoverage,
  intersectRegions,
  locate,
  sameRegion,
  uniteRegions,
  type Obstacle,
} from "@promptctl/candymotion";
import {
  aperture,
  apertureFrame,
  duplicateShutter,
  leftShutter,
  rectangle,
  rightShutter,
} from "./glasswing-shutters.js";
import { result } from "./result.js";

const frame = Symbol("clearance drawing");
function same(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error(
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}
function refuse(query: () => unknown) {
  try {
    query();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("expected a refused geometric reading");
}
const appearance = () => {
  throw Error("a footprint reading asked for paint");
};

for (const offset of [0, 2 ** 56])
  for (const turn of [false, true])
    for (const reverse of [false, true]) {
      const layout = { offset, turn, reverse };
      const ends = aperture(frame, "ends", layout);
      const [left, right, duplicate] = ends.obstacles;
      if (!left || !right || !duplicate)
        throw Error("expected the three shutter descriptions");
      if (
        ends.obstacles.some(
          ({ region }) => locate(region, ends.at(0, 0.5)) === "material",
        )
      )
        throw Error("the centre witness is obstructed");
      const sizes = [
        [[left, right], [leftShutter, rightShutter], 1],
        [[right], [rightShutter], 0.5],
        [[], [], 0],
        [
          [left, right, duplicate],
          [leftShutter, rightShutter, duplicateShutter],
          1,
        ],
      ] as const;
      for (const [obstacles, keys, size] of sizes) {
        const covered = footprintCoverage(ends.footprint, obstacles);
        same(
          [
            covered.overlapping.length,
            covered.touching.length,
            covered.blockedArea(),
          ],
          [keys.length, 0, size],
        );
        for (const key of keys)
          if (!covered.overlapping.includes(key))
            throw Error("lost responsible shutter");
        const reversed = footprintCoverage(
          ends.footprint,
          [...obstacles].reverse(),
        );
        same(reversed.blockedArea(), size);
        for (const key of keys)
          if (!reversed.overlapping.includes(key))
            throw Error("repacked shutter identity");
      }
      refuse(() => footprintCoverage(ends.footprint, [left, left]));

      for (const [trial, hits, touching, size] of [
        ["edge", 0, 1, 0],
        ["corner", 0, 1, 0],
        ["gap", 0, 0, 0],
        ["contained", 1, 0, 0.5],
        ["hole", 0, 0, 0],
      ] as const) {
        const { footprint, obstacles } = aperture(frame, trial, layout);
        const measured = footprintCoverage(footprint, obstacles);
        same(
          [
            measured.overlapping.length,
            measured.touching.length,
            measured.blockedArea(),
          ],
          [hits, touching, size],
        );
        if (
          (hits && measured.overlapping[0] !== rightShutter) ||
          (touching && measured.touching[0] !== rightShutter)
        )
          throw Error("lost selected shutter identity");
      }

      const { shape, shutter } = apertureFrame(frame, layout);
      const square = shape(rectangle(0, 0, 2, 2));
      const first = shutter(Symbol(), rectangle(0, 0, 1, 1));
      const diagonal = shutter(Symbol(), rectangle(1, 1, 2, 2));
      refuse(() => uniteRegions(first.region, diagonal.region));
      const covered = footprintCoverage(square, [first, diagonal]);
      same([covered.blockedArea(), covered.overlapping.length], [2, 2]);
      const l = shape([0, 0, 1, 0, 1, 1, 2, 1, 2, 2, 0, 2]);
      const other = shutter(Symbol(), [0, 0, 2, 0, 2, 2, 1, 2, 1, 1, 0, 1]);
      refuse(() => intersectRegions(l, other.region));
      const coveredL = footprintCoverage(l, [other]);
      same(
        [coveredL.blockedArea(), coveredL.overlapping[0] === other.id],
        [2, true],
      );

      const tiny = 2 ** -540;
      const micro = footprintCoverage(shape(rectangle(0, 0, tiny, tiny)), [
        shutter(Symbol(), rectangle(tiny / 2, 0, tiny * 1.5, tiny)),
      ]);
      same([micro.overlapping.length, micro.touching.length], [1, 0]);
      refuse(micro.blockedArea);

      const wide = shape(rectangle(0, 0, 4, 4));
      const a = shutter(Symbol(), rectangle(0, 0, 3, 3)),
        b = shutter(Symbol(), rectangle(1, 0, 4, 3)),
        c = shutter(Symbol(), rectangle(0, 1, 4, 4));
      same(footprintCoverage(wide, [a, b]).blockedArea(), 12);
      const full = footprintCoverage(wide, [a, b, c]);
      same([full.blockedArea(), full.overlapping.length], [16, 3]);
      const cross = [
        shutter(Symbol(), rectangle(0, 1, 3, 2)),
        shutter(Symbol(), rectangle(1, 0, 2, 3)),
        shutter(Symbol(), rectangle(1.25, 1.25, 1.75, 1.75)),
      ];
      const hidden = footprintCoverage(wide, cross);
      same([hidden.blockedArea(), hidden.overlapping.length], [5, 3]);

      const panel = shape(rectangle(0, 24, 58, 48), rectangle(72, 24, 130, 48));
      for (const [bevel, size] of [
        [17.5, 2364],
        [35, 1944],
      ] as const) {
        const rows = [
          [],
          [
            shutter(Symbol(), [-10, 24, 58 - bevel, 24, 58, 48, -10, 48]),
            shutter(Symbol(), [62, 24, 130 - bevel, 24, 130, 48, 62, 48]),
          ],
        ];
        const borrowed = {
          id: Symbol(),
          region: square,
          get paint() {
            return appearance();
          },
        };
        function* borrow() {
          for (const row of rows)
            for (const part of row) {
              borrowed.id = part.id;
              borrowed.region = part.region;
              yield borrowed;
            }
          borrowed.id = Symbol("unused row");
          borrowed.region = square;
        }
        const clipped = footprintCoverage(panel, borrow());
        same([clipped.blockedArea(), clipped.overlapping.length], [size, 2]);
        for (const original of rows[1]!)
          if (!clipped.overlapping.includes(original.id))
            throw Error("retained the borrowed obstacle row");
      }
    }

const stock = aperture(frame, "ends");
refuse(() => {
  // @ts-expect-error JavaScript can omit the footprint even for an empty selection.
  footprintCoverage(undefined, []);
});
same(footprintCoverage(stock.footprint, []).blockedArea(), 0);
const foreign = aperture(Symbol("foreign frame"), "ends");
refuse(() =>
  footprintCoverage<symbol, symbol>(stock.footprint, foreign.obstacles),
);
for (const unrelated of [0, 32, 64]) {
  const world = createTimedWorld(Symbol("print mask"), {
    unit: "simulation ms",
    value: 10,
  });
  type Shutters = ReadonlyArray<Obstacle<typeof frame>>;
  const [left, right] = stock.obstacles;
  let measures = 0;
  const survey = result(
    world.install<Shutters>(
      { id: Symbol(), initial: [left!, right!] },
      (items) => Object.freeze(items.slice()),
    ),
  );
  const meter = result(world.install({ id: Symbol(), initial: 0 }));
  for (let i = 0; i < unrelated; i++)
    result(world.install({ id: Symbol(), initial: i }));
  result(
    world.edit((draft) => {
      draft.derive(
        meter,
        (selected: Shutters) => {
          measures++;
          return footprintCoverage(stock.footprint, selected).blockedArea();
        },
        ["shutters"],
        {
          shutters: accepted(
            survey,
            (selected) => selected,
            (a, b) =>
              a.length === b.length &&
              a.every(
                (obstacle, index) =>
                  obstacle.id === b[index]!.id &&
                  sameRegion(obstacle.region, b[index]!.region),
              ),
          ),
        },
        (amount) => amount,
      );
    }),
  );
  result(world.time.advance(1));
  same(result(world.read(meter)), 1);
  const moved = aperture(frame, "ends", { reverse: true }).obstacles;
  result(world.set(survey, [moved[0]!, moved[1]!]));
  result(world.time.advance(360_000));
  same(measures, 1);
  result(world.set(survey, [right!]));
  result(world.time.advance(1));
  same([result(world.read(meter)), measures], [0.5, 2]);
  result(world.dispose());
}
