import {
  centredSites,
  polyline,
  type ShapedEmitter,
} from "@promptctl/candymotion";
import {
  fractureSites,
  type FractureMotion,
  type Separation,
} from "@promptctl/candymotion/rapier";

declare const emitter: ShapedEmitter<symbol, symbol>;
declare const split: Separation;
declare const motion: FractureMotion;
const world = polyline("world", [
  { id: Symbol(), at: { frame: "world", x: 0, y: 0 } },
  { id: Symbol(), at: { frame: "world", x: 4, y: 0 } },
]);
const stock = Symbol();
const material = polyline(
  stock,
  [
    { id: Symbol(), at: { frame: stock, x: 0, y: 0 } },
    { id: Symbol(), at: { frame: stock, x: 4, y: 0 } },
  ],
  2,
);
emitter.along(world, 4);
emitter.along([world, world], 4);
centredSites([material], 4);
fractureSites(split, 2, 4, motion);
// @ts-expect-error A material path requires a solved body to place it in world space.
emitter.along(material, 4);
// @ts-expect-error Independently moving sides need an explicit choice.
fractureSites(split, 2, 4, { kind: "sides", frame: {} });
