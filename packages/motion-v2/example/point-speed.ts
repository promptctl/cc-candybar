import { pointVelocity, worldPoint, type Point } from "@promptctl/candymotion";

const rotor = { x: 7, y: 3, vx: 0, vy: 0, spin: 2 };
const top: Point<"world"> = { frame: "world", x: 7, y: 3.5 };
const lower = pointVelocity(rotor, { ...top, y: 2.5 });
const upper = pointVelocity(rotor, top);
const side = pointVelocity(rotor, { ...top, x: 7.5, y: 3 });
if (
  upper.xPerSecond !== -1 ||
  lower.xPerSecond !== 1 ||
  upper.yPerSecond ||
  lower.yPerSecond ||
  side.yPerSecond !== 1 ||
  side.xPerSecond
)
  throw Error("missing spin");

// At this instant the counterface is horizontal and moves tangentially.
for (const vx of [0, -1, 2]) {
  const counterface = pointVelocity({ x: 7, y: 4, vx, vy: 0, spin: 0 }, top);
  if (upper.xPerSecond - counterface.xPerSecond !== -1 - vx)
    throw Error("slip");
}
function wrong(p: Point<"screen">) {
  // @ts-expect-error Project screen coordinates before using them in mechanics.
  return pointVelocity(rotor, p);
}
let refused = false;
try {
  wrong({ ...top, frame: "screen" });
} catch {
  refused = true;
}
if (!refused) throw Error("accepted screen coordinates");

const id = Symbol(),
  other = Symbol();
const rotating = { id, angle: Math.PI / 2, vx: 0, vy: 0, spin: 2 } as const;
// A position needs no velocity. The same local offset on the rotated
// plate should be the top world mark from the first measurement.
const pose = { id, x: 7, y: 3, angle: Math.PI / 2 } as const;
const pin = worldPoint(pose, { frame: { local: id }, x: 0.5, y: 0 });
if (pin.x !== top.x || pin.y !== top.y || pin.frame !== "world")
  throw Error("rotated position");
let wrongBody = false;
try {
  // @ts-expect-error A second body has its own local coordinates.
  worldPoint(pose, { frame: { local: other }, x: 0.5, y: 0 });
} catch {
  wrongBody = true;
}
if (!wrongBody) throw Error("foreign position");
const local = pointVelocity(rotating, { frame: { local: id }, x: 0.5, y: 0 });
if (local.xPerSecond !== -1 || Math.abs(local.yPerSecond) > 1e-12)
  throw Error("rotated arm");
const incorrect = () => {
  // @ts-expect-error A local mark on a different body cannot supply this reading.
  return pointVelocity(rotating, { frame: { local: other }, x: 0.5, y: 0 });
};
let mismatch = false;
try {
  incorrect();
} catch {
  mismatch = true;
}
if (!mismatch) throw Error("wrong body");

// A diagnostic row carries both positions and a display property. The
// reading uses only the coordinates selected by the point's frame.
export const distant = pointVelocity(
  {
    ...rotating,
    x: 2 ** 53,
    y: 2 ** 53,
    get paint() {
      throw Error("appearance");
    },
  },
  { frame: { local: id }, x: 0.5, y: 0 },
);
if (distant.xPerSecond !== local.xPerSecond) throw Error("offset lost");
