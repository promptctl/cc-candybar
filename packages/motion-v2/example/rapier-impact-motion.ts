import {
  centroid,
  createTimedWorld,
  partitionAtSites,
  locate,
  Region,
  worldPoint,
  type Point,
} from "@promptctl/candymotion";
import {
  actuation,
  assembly,
  captureLoad,
  loadRapier,
  onCarrier,
  separating,
  type AssemblyInput,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const R = await loadRapier();
const frame = Symbol("stock");
const at = (x: number, y: number): Point<typeof frame> => ({ frame, x, y });
const pane = new Region(frame, [[at(0, 0), at(4, 0), at(4, 2), at(0, 2)]]);
function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function near(actual: number, expected: number, tolerance = 0.0002) {
  check(
    Math.abs(actual - expected) < tolerance,
    `${actual} differs from ${expected}`,
  );
}
const sectors = partitionAtSites(
  pane,
  [at(0.5, 0.5), at(3, 0.75), at(1.5, 1.75)].map((at) => ({
    at,
    id: Symbol(),
  })),
).division;
check(!!sectors, "oblique walls");
const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
const names = [Symbol(), Symbol(), Symbol(), Symbol()];
const [state, port] = result(
  world.edit((d) =>
    assembly(d, R, {
      gravity: { x: 0, y: -10 },
      bodies: names.map((id, i) => ({
        id,
        x: 2 + i * 100,
        y: 1,
        angle: 0.37,
        shape: { kind: "plate" as const, region: pane, metresPerUnit: 1 },
        motion: { kind: "dynamic" as const, density: 1, vx: 3, spin: 2 },
      })),
    }),
  ),
);
const read = () => result(world.read(state));
const ids = names.map((name) => read().member(name)!);
const direct = onCarrier(ids[0]!, pane, at(1, 1));
check(!!direct, "default mark binds directly");
const splits = [
  direct,
  onCarrier(ids[1]!, sectors),
  onCarrier(ids[3]!, sectors),
];
const free = separating(direct);
function loadFreeSplit(input: AssemblyInput) {
  return "force" in input && input.force === undefined
    ? input.end.split
    : undefined;
}
check(
  captureLoad(free).end.split === direct && loadFreeSplit(free) === direct,
  "the load-free public type always carries its separation",
);
const actions = splits.map((split) => separating(split));
result(
  world.edit((d) => {
    for (const [i, action] of actions.entries())
      d.submit(port, String(i), action, captureLoad);
  }),
);
const conflicting = world.edit((d) =>
  d.submit(port, "duplicate", separating(direct), captureLoad),
);
check(!conflicting.accepted, "duplicate donor is refused before solving");
// A malformed supplied load must not be reinterpreted as a load-free break.
const spare = onCarrier(ids[2]!, sectors);
const force = {
  target: { id: ids[2]!, accepts: "N" },
  at: { frame: "world", x: 202, y: 1 },
  x: { unit: "N", value: 0 },
  y: { unit: "N", value: 0 },
};
for (const invalid of [
  null,
  undefined,
  { ...force, target: { accepts: "N" } },
  { ...force, target: { id: ids[2]! } },
]) {
  let refused = false;
  try {
    const action = Reflect.apply(separating, undefined, [invalid, spare]);
    refused = !world.edit((d) => d.submit(port, "invalid", action, captureLoad))
      .accepted;
  } catch {
    refused = true;
  }
  check(refused, "invalid supplied force is refused");
}
for (const invalid of [null, undefined, false]) {
  let refused = false;
  try {
    Reflect.apply(onCarrier, undefined, [ids[2]!, invalid]);
  } catch {
    refused = true;
  }
  check(refused, "invalid prepared division is refused");
}
for (const release of [undefined, { id: Symbol(), key: Symbol() }]) {
  let refused = false;
  try {
    Reflect.apply(actuation, undefined, [undefined, release]);
  } catch {
    refused = true;
  }
  check(refused, "ordinary actuation requires a force even when releasing");
}
result(world.time.advance(1));
const accepted = read();
const reference = accepted.get(ids[2]!)!;
check(!!reference.mass, "the intact peer has measured mass");
for (const [i, split] of splits.entries()) {
  const offset = i === 2 ? 300 : i * 100;
  check(
    !accepted.get(split.carrier) && accepted.applied(actions[i]!),
    "one accepted replacement",
  );
  let mass = 0,
    px = 0,
    py = 0,
    angular = 0,
    energy = 0;
  for (const part of split.division.parts) {
    const id = accepted.member(split.key(part.id))!;
    const pose = accepted.get(id)!;
    const c = centroid(part.region),
      dx = c.x - 2,
      dy = c.y - 1;
    const cos = Math.cos(reference.angle),
      sin = Math.sin(reference.angle);
    const rx = dx * cos - dy * sin,
      ry = dx * sin + dy * cos;
    near(pose.x, reference.x - 200 + offset + rx);
    near(pose.y, reference.y + ry);
    near(pose.vx, reference.vx - reference.spin * ry);
    near(pose.vy, reference.vy + reference.spin * rx);
    near(pose.spin, reference.spin);
    check(!!pose.mass, "each child carries mass properties");
    const m = pose.mass.mass,
      j = pose.mass.inertia;
    mass += m;
    px += m * pose.vx;
    py += m * pose.vy;
    angular += j * pose.spin + m * (rx * pose.vy - ry * pose.vx);
    energy += (j * pose.spin ** 2 + m * (pose.vx ** 2 + pose.vy ** 2)) / 2;
  }
  near(mass, 8);
  near(px, 24);
  near(py, 8 * reference.vy);
  near(angular, 80 / 3);
  near(energy, 188 / 3 + 4 * reference.vy ** 2);
}
for (const part of sectors.parts)
  check(
    accepted.member(splits[1]!.key(part.id)) !==
      accepted.member(splits[2]!.key(part.id)),
    "a reused pattern gives each carrier its own lives",
  );
check(
  !world.edit((d) => d.submit(port, "stale", actions[0]!, captureLoad))
    .accepted,
  "retired carrier cannot break again",
);
check(
  locate(pane, at(1, 1)) === "material",
  "the source pattern remains reusable",
);
result(world.dispose());

// Each actual pair of installed sectors must open freely and resist closure
// at every fresh wall, including walls not used to orient a collider.
for (const seam of sectors.seams) {
  const dx = seam.end.x - seam.start.x,
    dy = seam.end.y - seam.start.y;
  const length = Math.hypot(dx, dy),
    c = Math.cos(0.37),
    s = Math.sin(0.37);
  const nx = (-dy * c - dx * s) / length,
    ny = (-dy * s + dx * c) / length;
  for (const opening of [true, false]) {
    const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
    const name = Symbol();
    const [state, port] = result(
      w.edit((d) =>
        assembly(d, R, {
          gravity: { x: 0, y: 0 },
          bodies: [
            {
              id: name,
              x: 2,
              y: 1,
              angle: 0.37,
              friction: 0,
              shape: { kind: "plate", region: pane, metresPerUnit: 1 },
              motion: { kind: "dynamic", density: 1 },
            },
          ],
        }),
      ),
    );
    const read = () => result(w.read(state));
    const split = onCarrier(read().member(name)!, sectors);
    result(
      w.edit((d) => d.submit(port, "break", separating(split), captureLoad)),
    );
    result(w.time.advance(1));
    const a = read().member(split.key(seam.a))!,
      b = read().member(split.key(seam.b))!;
    for (const part of sectors.parts) {
      const id = read().member(split.key(part.id))!;
      if (id !== a && id !== b) result(w.set(state, { kind: "remove", id }));
    }
    const sign = opening ? 1 : -1;
    result(
      w.edit((d) => {
        for (const [id, side] of [
          [a, sign],
          [b, -sign],
        ] as const) {
          const pose = read().get(id)!;
          check(!!pose.mass, "sector mass");
          const m = pose.mass.mass;
          d.submit(
            port,
            String(side),
            {
              target: { id, accepts: "N s" },
              at: worldPoint(pose, pose.mass.centre),
              x: { unit: "N s", value: m * side * nx },
              y: { unit: "N s", value: m * side * ny },
            },
            captureLoad,
          );
        }
      }),
    );
    result(w.time.advance(1));
    const after = read(),
      left = after.get(a)!,
      right = after.get(b)!;
    const speed = (left.vx - right.vx) * nx + (left.vy - right.vy) * ny;
    const impulse = after.contacts.reduce(
      (sum, contact) =>
        contact.kind === "solved" &&
        ((contact.from === a && contact.to === b) ||
          (contact.from === b && contact.to === a))
          ? sum + Math.hypot(contact.impulse.x, contact.impulse.y)
          : sum,
      0,
    );
    if (opening) {
      near(speed, 2, 0.02);
      check(impulse < 0.001, "opening has no collision impulse");
    } else {
      check(
        speed > -1.5 && impulse > 0.01,
        `closure must resist at every seam: ${speed}, ${impulse}`,
      );
    }
    result(w.dispose());
  }
}

// A hole remains empty in the live compound after a multi-wall replacement.
{
  const punched = new Region(frame, [
    [at(0, 0), at(4, 0), at(4, 2), at(0, 2)],
    [at(0.4, 0.4), at(0.8, 0.4), at(0.8, 0.8), at(0.4, 0.8)],
  ]);
  const pattern = partitionAtSites(
    punched,
    [at(1, 0.5), at(3, 0.75), at(1.5, 1.75)].map((at) => ({
      at,
      id: Symbol(),
    })),
  ).division;
  check(!!pattern, "punched partition");
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const name = Symbol(),
    probe = Symbol();
  const [state, port] = result(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: name,
            x: centroid(punched).x,
            y: centroid(punched).y,
            shape: { kind: "plate", region: punched, metresPerUnit: 1 },
            motion: { kind: "dynamic", density: 1 },
          },
        ],
      }),
    ),
  );
  const read = () => result(w.read(state));
  const split = onCarrier(read().member(name)!, pattern);
  result(
    w.edit((d) => d.submit(port, "break", separating(split), captureLoad)),
  );
  result(w.time.advance(1));
  result(
    w.set(state, {
      kind: "add",
      body: {
        id: probe,
        x: 0.6,
        y: 0.6,
        shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.05 },
        motion: { kind: "dynamic", density: 1 },
      },
    }),
  );
  result(w.time.advance(1));
  const life = read().member(probe)!;
  check(
    !read().contacts.some(
      (contact) => contact.from === life || contact.to === life,
    ),
    "a probe in the hole does not touch a successor",
  );
  result(w.dispose());
}
