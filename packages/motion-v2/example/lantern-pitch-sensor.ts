import {
  cone,
  directionalSource,
  materialFrame,
  mountedSource,
  pitchSites,
  polyline,
  type Point,
  type Quantity,
} from "@promptctl/candymotion";

const coordinateFrame = Symbol("sensor stations");
const mount = Symbol("sensor support");
const placement = materialFrame(
  { frame: coordinateFrame, x: 2 ** 56, y: -(2 ** 56) },
  0.5,
);
const authorPoint = (x: number, y: number) =>
  placement.material(placement.local(x, y));
const knots = [
  { id: Symbol("start"), at: authorPoint(0, 0) },
  { id: Symbol("corner"), at: authorPoint(2, 0) },
  { id: Symbol("finish"), at: authorPoint(2, 1) },
];
const measured = polyline(coordinateFrame, knots, 0.5);
const metres = (value: number): Quantity<"m"> => ({ unit: "m", value });
const probe = (x: number, y: number): Point<"world"> => ({
  frame: "world",
  x,
  y,
});
const pose = { id: mount, x: 10, y: 20, angle: Math.PI / 2 };
const sites = pitchSites(measured, {
  origin: metres(0.25),
  pitch: metres(1),
  end: "include",
});
let visited = 0;
for (const { distance, sample } of sites) {
  const source = mountedSource(
    pose,
    directionalSource(placement.on(mount, sample.at), sample.tangent),
  );
  const detects = cone(source, 0.9);
  const beforeTurn = distance.value < 2;
  const x = beforeTurn ? 10 : 10 - (distance.value - 2);
  const y = beforeTurn ? 20 + distance.value : 22;
  const ahead = beforeTurn ? probe(x, y + 1) : probe(x - 1, y);
  const behind = beforeTurn ? probe(x, y - 1) : probe(x + 1, y);
  if (
    Math.abs(source.at.x - x) > 1e-14 ||
    Math.abs(source.at.y - y) > 1e-14 ||
    !detects(ahead) ||
    detects(behind)
  )
    throw Error("sensor position or bearing did not follow the pitched rail");
  visited++;
}
if (visited !== 3 || [...sites].length !== 3)
  throw Error("the sensor layout did not preserve its authored pitch");
