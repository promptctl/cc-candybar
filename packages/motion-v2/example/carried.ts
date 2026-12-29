import {
  Region,
  cut,
  materialFrame,
  plateMass,
  plateFrame,
  regionId,
  pointVelocity,
  type Point,
} from "@promptctl/candymotion";

const material = { metresPerUnit: 1, kilogramsPerSquareMetre: 1 };
function close(actual: number, expected: number) {
  if (!(Math.abs(actual - expected) < 1e-10))
    throw Error(`expected ${expected}, got ${actual}`);
}
const source = Symbol();
const motion = { x: 11, y: -7, vx: 2, vy: 0, angle: 0, spin: 6 / 7 };
type Pose = typeof motion;

// Check about an independent world point. Measuring spin alone would
// discard the orbital part even if the total linear momentum agrees.
function balance(
  states: ReadonlyArray<Pose & { mass: number; inertia: number }>,
  px: number,
  py: number,
  angular: number,
) {
  let m = 0,
    x = 0,
    y = 0,
    h = 0;
  for (const p of states) {
    const a = p.mass * p.vx,
      b = p.mass * p.vy;
    m += p.mass;
    x += a;
    y += b;
    h += p.inertia * p.spin + (p.x - 3) * b - (p.y + 2) * a;
  }
  close(m, 12);
  close(x, px);
  close(y, py);
  close(h, angular);
}

function check(
  shape: "ring" | "beam",
  region: Region<typeof source>,
  pose: Pose,
  start: Point<typeof source>,
  end: Point<typeof source>,
  mark: Point<typeof source>,
) {
  const whole = plateMass(region, material);
  const carrier = materialFrame(whole.centroid, 1);
  const parts = cut(region, start, end).map(({ region }) => ({
    id: regionId(),
    ...plateMass(region, material),
  }));
  if (parts.length !== 2) throw Error("expected two pieces");
  const parent = carrier.motion(mark, pose);
  const arm = carrier.metres(mark);
  const id = Symbol();
  const velocity = pointVelocity(
    { ...pose, id },
    { frame: { local: id }, x: arm.x, y: arm.y },
  );
  close(velocity.xPerSecond, parent.vx);
  close(velocity.yPerSecond, parent.vy);
  close(whole.inertia, 40);
  for (const items of [parts, parts.slice().reverse()]) {
    const children = items.map((part) => ({
      ...part,
      ...carrier.motion(part.centroid, pose),
    }));
    const [left, right] = children.sort(
      (a, b) => carrier.metres(a.centroid).x - carrier.metres(b.centroid).x,
    );
    if (!left || !right || left.id === right.id) throw Error("merged regions");
    const after = materialFrame(right.centroid, 1).motion(mark, right);
    for (const key of ["x", "y", "vx", "vy", "angle", "spin"] as const)
      close(after[key], parent[key]);
    if (shape === "ring") {
      // A 24 N s impulse along x at a world arm y = -10/7 m from rest.
      balance(children, 24, 0, 24 * (5 + 10 / 7));
      for (const p of children) {
        close(p.mass, 6);
        close(p.inertia, 71 / 6);
        close(p.spin, 6 / 7);
      }
      const turn = pose.angle !== 0;
      close(left.vx, turn ? 3 : 2);
      close(left.vy, turn ? 0 : -1);
      close(right.vx, turn ? 1 : 2);
      close(right.vy, turn ? 0 : 1);
      close(after.vx, turn ? 5 / 7 : 2);
      close(after.vy, turn ? 0 : 9 / 7);
    } else {
      balance(children, -36, 48, 144);
      close(left.mass, 4);
      close(right.mass, 8);
      close(left.inertia, 8 / 3);
      close(right.inertia, 40 / 3);
      close(left.vx, -5.4);
      close(left.vy, 5.8);
      close(right.vx, -1.8);
      close(right.vy, 3.1);
      close(after.vx, -0.75);
      close(after.vy, 3.25);
    }
  }
}

for (const offset of [0, 2 ** 56]) {
  const frame = materialFrame({ frame: source, x: offset, y: offset }, 1);
  const p = (x: number, y: number) => frame.material(frame.local(x, y));
  const rectangle = (a: number, b: number, c: number, d: number) => [
    p(a, b),
    p(c, b),
    p(c, d),
    p(a, d),
  ];
  const hollow = new Region(source, [
    rectangle(0, 0, 4, 4),
    rectangle(1, 1, 3, 3),
  ]);
  for (const angle of [0, Math.PI / 2])
    check("ring", hollow, { ...motion, angle }, p(2, 0), p(2, 4), p(3.5, 2));
  check(
    "beam",
    new Region(source, [rectangle(0, 0, 6, 2)]),
    { ...motion, angle: Math.atan2(0.8, 0.6), vx: -3, vy: 4, spin: -1.5 },
    p(2, 0),
    p(2, 2),
    p(4.5, 1.5),
  );
}

function square(size: number) {
  const p = (x: number, y: number) => ({ frame: source, x, y }) as const;
  return new Region(source, [[p(0, 0), p(size, 0), p(size, size), p(0, size)]]);
}

for (const direction of [-1, 1]) {
  // Drawing area outside binary64 is irrelevant to the physical metre.
  const size = 2 ** (600 * direction);
  const frame = plateFrame(square(size), 1 / size);
  const corner = frame.motion({ frame: source, x: size, y: 0 }, motion);
  close(corner.x, 11.5);
  close(corner.vy, 3 / 7);
  // Density brings the fourth power back into range.
  const { mass, inertia } = plateMass(square(2 ** (300 * direction)), {
    metresPerUnit: 1,
    kilogramsPerSquareMetre: 2 ** (-1000 * direction),
  });
  close(mass / 2 ** (-400 * direction), 1);
  close(inertia / 2 ** (200 * direction), 1 / 6);
}
