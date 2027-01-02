import { dividePlate, Region, type Point } from "@promptctl/candymotion";
import {
  assembly,
  fractureSites,
  loadRapier,
  onCarrier,
} from "@promptctl/candymotion/rapier";
import { createTimedWorld } from "@promptctl/candymotion";
import { result } from "./result.js";

const stock = Symbol("stock");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
const plate = new Region(stock, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
const tile = Symbol("tile");
const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
const rapier = await loadRapier();
const [parts] = result(
  world.edit((d) =>
    assembly(d, rapier, {
      gravity: { x: 0, y: 0 },
      bodies: [
        {
          id: tile,
          x: 2,
          y: 1,
          shape: { kind: "plate", region: plate, metresPerUnit: 1 },
          motion: { kind: "dynamic", density: 1, vx: 1, spin: 2 },
        },
      ],
    }),
  ),
);
const frame = result(world.read(parts));
const id = frame.member(tile);
const carrier = id && frame.get(id);
if (!id || !carrier) throw Error("missing carrier");
const split = onCarrier(id, dividePlate(plate, at(2, 0), at(2, 2)));
const sites = Array.from(
  fractureSites(split, 1, 2, { kind: "shared", carrier }),
);
if (
  sites.length !== 2 ||
  sites[0]?.at.y !== 0.5 ||
  sites[1]?.at.y !== 1.5 ||
  sites[0].velocity.xPerSecond !== 2 ||
  sites[1].velocity.xPerSecond !== 0
)
  throw Error("fracture sites did not carry the plate motion");
result(world.dispose());
