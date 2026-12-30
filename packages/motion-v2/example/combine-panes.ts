import {
  accepted,
  area,
  capturePoint,
  createTimedWorld,
  intersectRegions,
  locate,
  nearest,
  sameRegion,
  type Point,
  type Region,
  type RegionIntersection,
} from "@promptctl/candymotion";
import { panePair } from "./glasswing-combine.js";
import { result } from "./result.js";

const frame = Symbol("two glass designs");

function same(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected))
    throw Error(
      `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
}

function overlap<R extends symbol>(reading: RegionIntersection<R>) {
  if (reading.kind !== "overlap") throw Error("expected common material");
  return reading.material;
}

for (const offset of [0, 2 ** 56])
  for (const turn of [false, true])
    for (const reverse of [false, true]) {
      const layout = { offset, turn, reverse };
      const stripe = panePair(frame, "stripe", layout);
      const clipped = overlap(intersectRegions(stripe.left, stripe.right));
      same(area(clipped.region), 1);
      same(
        clipped.originsAt(stripe.mark).map(({ operand }) => operand),
        ["left"],
      );

      const contained = panePair(frame, "contained", layout);
      const inner = overlap(intersectRegions(contained.left, contained.right));
      if (!sameRegion(inner.region, contained.right))
        throw Error("lost containment");
      same(
        inner.originsAt(contained.mark).map(({ operand }) => operand),
        ["right"],
      );

      for (const name of ["touch", "corner", "gap"] as const) {
        const { left, right, mark } = panePair(frame, name, layout);
        const gap = name === "gap";
        same(intersectRegions(left, right).kind, gap ? "disjoint" : "touching");
        for (const source of [left, right]) {
          same(locate(source, mark), gap ? "exterior" : "boundary");
          const witness = nearest(source, mark);
          same(
            [
              witness.signed,
              witness.points.length,
              witness.points[0].edges.length,
            ],
            [gap ? 0.125 : 0, 1, name === "corner" ? 2 : 1],
          );
        }
      }

      const { left, right, mark } = panePair(frame, "slant", layout);
      const shared = overlap(intersectRegions(left, right));
      same(area(shared.region), 9.75);
      const reversed = overlap(intersectRegions(right, left));
      if (!sameRegion(shared.region, reversed.region))
        throw Error("operand traversal changed coverage");
      const captured = capturePoint(frame, mark);
      const origins = shared.originsAt(captured);
      same(origins.map(({ operand }) => operand).sort(), ["left", "right"]);
      same(
        reversed
          .originsAt(captured)
          .map(({ operand }) => operand)
          .sort(),
        ["left", "right"],
      );
      for (const origin of origins) {
        const source = origin.operand === "left" ? left : right;
        if (source !== origin.region)
          throw Error("printer lost the input shape");
        same(
          shared.survivors(origin.operand, origin.region, origin.at).length,
          1,
        );
      }
      same(shared.survivors("right", left, captured).length, 0);
      const rounded: Point<typeof frame> = {
        frame,
        x: captured.x,
        y: captured.y,
      };
      if (shared.originsAt(rounded).some((origin) => origin.region === right))
        throw Error("rounded coordinates supplied exact ancestry");
      const sameStock = overlap(intersectRegions(left, left));
      same(
        sameStock.originsAt(captured).map(({ operand }) => operand),
        ["left", "right"],
      );
    }

const outside = Symbol("unplaced");
const sameNumbers = panePair(outside, "stripe").right;
try {
  intersectRegions<symbol>(panePair(frame, "stripe").left, sameNumbers);
  throw Error("combined unplaced regions");
} catch (error) {
  if (!(error instanceof RangeError)) throw error;
}

const base = panePair(frame, "stripe");
for (const unrelated of [0, 32, 64]) {
  const world = createTimedWorld(Symbol("overlap gauge"), {
    unit: "simulation ms",
    value: 10,
  });
  function stock(region: Region<typeof frame>) {
    return Object.freeze({
      region,
      get paint(): never {
        throw Error("the area gauge asked for paint");
      },
    });
  }
  const right = result(
    world.install(
      { id: Symbol(), initial: stock(base.right) },
      (value) => value,
    ),
  );
  const gauge = result(world.install({ id: Symbol(), initial: 0 }));
  for (let i = 0; i < unrelated; i++)
    result(
      world.install(
        { id: Symbol(), initial: stock(base.left) },
        (value) => value,
      ),
    );
  let calculations = 0;
  result(
    world.edit((d) => {
      d.derive(
        gauge,
        (next: Region<typeof frame>) => {
          calculations++;
          const reading = intersectRegions(base.left, next);
          return reading.kind === "overlap" ? area(reading.material.region) : 0;
        },
        ["stock"],
        { stock: accepted(right, (value) => value.region, sameRegion) },
        (amount) => amount,
      );
    }),
  );
  result(world.time.advance(1));
  same(result(world.read(gauge)), 1);
  const retained = overlap(
    intersectRegions(base.left, result(world.read(right)).region),
  );
  result(
    world.set(right, stock(panePair(frame, "stripe", { reverse: true }).right)),
  );
  result(world.time.advance(360_000));
  same(calculations, 1);
  result(world.set(right, stock(panePair(frame, "touch").right)));
  result(world.time.advance(1));
  same([calculations, result(world.read(gauge))], [2, 0]);
  same(
    retained.originsAt(base.mark).map(({ operand }) => operand),
    ["left"],
  );
  result(world.dispose());
}
