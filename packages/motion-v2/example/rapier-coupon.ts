import { Region, locate, measure, type Point } from "@promptctl/candymotion";
import { contactOf, loadRapier } from "@promptctl/candymotion/rapier";
import { markedCut, ring } from "./marked-cut.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { result } from "./result.js";
import { installPlate, landing } from "./rapier-landing.js";

const rapier = await loadRapier();

function close(value: number, expected: number) {
  if (!(Math.abs(value - expected) < 0.00001))
    throw new Error(`Expected ${expected}, got ${value}`);
}

// [LAW:behavior-not-structure] A 2 m square of unit density has mass 4 and central inertia 8/3.
// The press acts for one interval. Reversing the arm must only reverse the spin.
function press(height: number) {
  const blank = Symbol("coupon stock");
  const p = (x: number, y: number): Point<typeof blank> => ({
    frame: blank,
    x,
    y,
  });
  const coupon = markedCut(
    new Region(blank, [[p(0, 0), p(4, 0), p(4, 2), p(0, 2)]]),
    [p(2, 0), p(2, 2)],
    {
      face: { representation: blank, domain: "face", id: Symbol() },
      local: p(3, 1.5),
    },
    (at) => (at.local.y > 1 ? "#12aada" : "#101010"),
    -2,
  );
  if (coupon.drawing.local.x !== 1 || coupon.ink !== "#12aada")
    throw new Error("Coupon print");
  const test = installPlate(rapier, coupon.region, { x: 0, y: 0, angle: 0 }, 0);
  const { id, world, state } = test;
  result(
    test.submit("press", {
      target: { id, accepts: "N" },
      at: test.at(p(3, height)),
      x: { unit: "N", value: 8 },
      y: { unit: "N", value: 0 },
    }),
  );
  result(world.time.advance(1));
  const pose = result(world.read(state)).get(id);
  if (!pose) throw new Error("Missing test coupon");
  close(pose.vx, 0.02);
  close(pose.spin, ((1 - height) * 0.08) / (8 / 3));
  if (!(pose.x > 0 && pose.x < 0.02 * 0.01))
    throw new Error("Expected acceleration during the interval");
  result(world.time.advance(1));
  const coast = result(world.read(state)).get(id);
  if (!coast || coast.vx !== pose.vx || coast.spin !== pose.spin)
    throw new Error("Press stayed on");
  result(world.dispose());
}
press(1.5);
press(0.5);

function horizontal(angle: number, colour: string, fixed?: Point<"world">) {
  const piece = ring(colour);
  const { area, centroid } = measure(piece.region);
  close(area, 6);
  close(centroid.x, 19 / 6);
  close(centroid.y, 2);
  if (piece.ink !== colour || piece.drawing.local.x !== 13.5)
    throw new Error("Source ink");
  const test = installPlate(rapier, piece.region, { x: 0, y: 0, angle }, 0);
  const { id, world, state } = test;
  result(
    test.submit("tap", {
      target: { id, accepts: "N s" },
      at: fixed ?? test.at(piece.mark),
      x: { unit: "N s", value: 1 },
      y: { unit: "N s", value: 0 },
    }),
  );
  result(world.time.advance(1));
  const pose = result(world.read(state)).get(id);
  if (!pose) throw new Error("Missing plate");
  close(pose.vx, 1 / 6);
  close(pose.vy, 0);
  result(world.dispose());
  return pose.spin;
}

const quarterTurn = Math.PI / 2;
const warm = "#ee7744";
const spin = horizontal(quarterTurn, warm);
close(spin, -2 / 71);
close(horizontal(0, warm), 0);
close(horizontal(quarterTurn, warm, { frame: "world", x: 1 / 3, y: 0 }), 0);
if (horizontal(quarterTurn, "#229966") !== spin)
  throw new Error("Ink changed motion");

// Both points belong to the same strip of material. With a −12 N s
// impulse, the arms +1/3 and −1/24 m produce opposite angular velocities.
const moved = landing(rapier, ring(warm, { x: 3.125 }));
result(moved.world.time.advance(1));
const other = result(moved.world.read(moved.state)).get(moved.id);
if (!other) throw Error("Missing plate");
result(moved.world.dispose());
const part = ring(warm);
// Both sides of the cut still use the sheet frame. Neither a mark on
// the opposite side nor a spot in the opening is printed on this plate.
const costs = nativeCost();
for (const x of [0.5, 2]) {
  const mark = { frame: part.region.representation, x, y: 2 };
  try {
    landing(
      { ...rapier, ...counted(rapier, () => costs) },
      { region: part.region, mark },
    );
  } catch (error) {
    if (error instanceof RangeError && !costs.worlds) continue;
    throw error;
  }
  throw new Error("Accepted a mark outside the plate");
}
const run = landing(rapier, part);
const { world, id, base, port, state } = run;
const reader = result(world.subscribe(port));
const pose = () => result(world.read(state)).get(id);
result(world.time.advance(1));
const falling = pose();
if (!falling) throw new Error("Release");
close(falling.vy, -2.1);
close(other.vy, falling.vy);
close(falling.spin, -24 / 71);
close(other.spin, 3 / 71);
const mark = run.frame.world(part.mark, falling);
const drop = world.time.advance(599);
result(drop);
if (!pose()?.sleeping || world.time.wake) throw new Error("First rest");
const hit = drop.occurrences
  .map(contactOf)
  .find((c) => c?.kind === "solved" && c.began);
if (hit?.kind !== "solved") throw new Error("No solved impact");
const impulse = hit.impulse.y;
result(run.strike());
result(world.time.advance(1));
const rising = pose();
if (!rising || rising.vy <= 0 || rising.sleeping)
  throw new Error("Did not lift");
result(world.time.advance(599));
if (!pose()?.sleeping || world.time.wake) throw new Error("Second rest");
result(run.retire());
if (pose() || !result(world.read(state)).get(base) || run.strike().accepted)
  throw new Error("Wrong lifetime");
result(world.dispose());

// The slow reader can still identify both accepted impacts after the native world is gone.
const impacts = reader.read().flatMap((event) => {
  if (event.kind !== "occurrence") return [];
  const c = contactOf(event);
  if (c?.kind !== "solved" || !c.began) return [];
  const onPiece = c.from === base && c.to === id && c.impulse.y > 0;
  const onFloor = c.from === id && c.to === base && c.impulse.y < 0;
  if (!onPiece && !onFloor) throw new Error("Expected a supporting reaction");
  return [c];
});
const [first, second] = impacts;
if (
  impacts.length !== 2 ||
  first?.impulse.y !== impulse ||
  !second ||
  second.interval.end.value <= 600
)
  throw new Error("Missing retained impacts");
if (part.ink !== warm || locate(part.region, part.mark) !== "material")
  throw new Error("Lost print");
close(mark.x, falling.x + Math.cos(falling.angle) / 3);
close(mark.y, falling.y + Math.sin(falling.angle) / 3);
