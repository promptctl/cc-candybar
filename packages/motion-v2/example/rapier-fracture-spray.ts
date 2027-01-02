import {
  ballistic,
  createTimedWorld,
  emitter,
  flight,
  Region,
  type Point,
} from "@promptctl/candymotion";
import {
  assembly,
  breakOnImpact,
  loadRapier,
  sprayOnBreak,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const stock = Symbol("sheet");
const mark = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const sheet = new Region(stock, [
  [mark(0, 0), mark(4, 0), mark(4, 2), mark(0, 2)],
]);
const tile = Symbol("tile");
const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
const rapier = await loadRapier();
const [parts, loads] = result(
  world.edit((d) =>
    assembly(d, rapier, {
      gravity: { x: 0, y: 0 },
      bodies: [
        {
          id: tile,
          x: 2,
          y: 1,
          shape: { kind: "plate", region: sheet, metresPerUnit: 1 },
          motion: { kind: "dynamic", density: 1 },
        },
        {
          id: Symbol("hammer"),
          x: 1,
          y: 2.5,
          shape: { kind: "box", halfWidth: 0.1, halfHeight: 0.1 },
          motion: { kind: "dynamic", density: 25, vx: 1, vy: -10 },
        },
      ],
    }),
  ),
);
const id = result(world.read(parts)).member(tile);
if (!id) throw Error("missing tile");
const zero = { unit: "m/s²", value: 0 } as const;
const population = result(
  world.edit((d) =>
    flight(d, Symbol(), ballistic({ frame: "world", x: zero, y: zero })),
  ),
);
const sparks = result(emitter(world, population, { lifetime: "manual" }));
result(
  breakOnImpact(
    world,
    parts,
    loads,
    id,
    sheet,
    { unit: "N s", value: 1 },
    { kind: "through", direction: [0, 1] },
  ),
);
result(sprayOnBreak(world, sparks.grains, parts, id, 3));
result(world.time.advance(6));
if (result(world.read(sparks.grains.state)).member(0))
  throw Error("birth preceded break");
result(world.time.advance(1));
const born = result(world.read(sparks.grains.state));
for (let n = 0; n < 3; n++)
  if (!born.member(n)) throw Error(`missing spark ${n}`);
result(world.dispose());
