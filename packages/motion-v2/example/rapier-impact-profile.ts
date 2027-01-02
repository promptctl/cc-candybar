import {
  createTimedWorld,
  partitionAtSites,
  Region,
  worldPoint,
  type Point,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  loadRapier,
  onCarrier,
  separating,
} from "@promptctl/candymotion/rapier";
import { result } from "./result.js";

const R = await loadRapier();
const stock = Symbol("stock");
const at = (x: number, y: number): Point<typeof stock> => ({
  frame: stock,
  x,
  y,
});
function check(ok: boolean, message: string): asserts ok {
  if (!ok) throw Error(message);
}

function junction(
  region: Region<typeof stock>,
  { x, y }: Point<typeof stock>,
  [u, v]: readonly [number, number],
) {
  const sites = [-1, 1].flatMap((i) =>
    [-1, 1].map((j) => at(x + (i * u - j * v) / 4, y + (i * v + j * u) / 4)),
  );
  const partition = partitionAtSites(
    region,
    sites.map((at) => ({ at, id: Symbol() })),
  ).division;
  if (!partition) throw Error("expected junction");
  return partition;
}

function trial(
  region: Region<typeof stock>,
  mark: Point<typeof stock>,
  direction: readonly [number, number],
  angle: number,
) {
  const pattern = junction(region, mark, direction);
  function setup() {
    const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
    const name = Symbol();
    const [state, port] = result(
      w.edit((d) =>
        assembly(d, R, {
          gravity: { x: 0, y: 0 },
          bodies: [
            {
              id: name,
              x: 0,
              y: 0,
              angle,
              friction: 0,
              shape: { kind: "plate", region, metresPerUnit: 1 },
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
    return { w, state, port, read, split };
  }
  {
    const { w, read, split } = setup();
    result(w.time.advance(1));
    for (const part of pattern.parts) {
      const p = read().get(read().member(split.key(part.id))!)!;
      check(
        Math.hypot(p.vx, p.vy, p.spin) < 0.001,
        `resting child moved: ${p.vx},${p.vy},${p.spin}`,
      );
    }
    result(w.dispose());
  }
  for (const seam of pattern.seams)
    for (const opening of [true, false]) {
      const { w, state, port, read, split } = setup();
      const a = read().member(split.key(seam.a))!,
        b = read().member(split.key(seam.b))!;
      for (const part of pattern.parts) {
        const id = read().member(split.key(part.id))!;
        if (id !== a && id !== b) result(w.set(state, { kind: "remove", id }));
      }
      const dx = seam.end.x - seam.start.x,
        dy = seam.end.y - seam.start.y;
      const length = Math.hypot(dx, dy),
        c = Math.cos(angle),
        s = Math.sin(angle);
      const nx = (-dy * c - dx * s) / length,
        ny = (-dy * s + dx * c) / length;
      const sign = opening ? 1 : -1;
      result(
        w.edit((d) => {
          for (const [id, side] of [
            [a, sign],
            [b, -sign],
          ] as const) {
            const pose = read().get(id)!;
            check(!!pose.mass, "child mass");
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
        (sum, hit) =>
          hit.kind === "solved" &&
          ((hit.from === a && hit.to === b) || (hit.from === b && hit.to === a))
            ? sum + Math.hypot(hit.impulse.x, hit.impulse.y)
            : sum,
        0,
      );
      check(
        opening
          ? Math.abs(speed - 2) < 0.02 && impulse < 0.001
          : speed > -1.5 && impulse > 0.01,
        `seam ${seam.start.x},${seam.start.y} → ${seam.end.x},${seam.end.y}, opening ${opening}: ${speed}, ${impulse}`,
      );
      result(w.dispose());
    }
}

trial(
  new Region(stock, [[at(0, 0), at(6, 0), at(6, 1), at(2.1, 4.9), at(0, 7)]]),
  at(1, 1),
  [1, 0],
  0.63,
);
trial(
  new Region(stock, [
    [at(0, 0), at(6, 0), at(6, 6), at(0, 6)],
    [at(3.5, 2.25), at(4.5, 2.25), at(4.5, 3), at(3.5, 3)],
  ]),
  at(2, 2.5),
  [2, 1],
  0.61,
);
for (const [bottom, top] of [
  [0, 3.5],
  [-2, 6],
] as const)
  trial(
    new Region(stock, [
      [at(0, bottom), at(6, bottom), at(6, top), at(0, top)],
      [at(3.5, 2.25), at(4.5, 2.25), at(4.5, 3), at(3.5, 3)],
    ]),
    at(2, 2.5),
    [2, 1],
    0.61,
  );
trial(
  new Region(stock, [
    [at(0, 0), at(6, 0), at(6, 6), at(0, 6)],
    [at(1.5, 2.25), at(2.5, 2.25), at(2.5, 3), at(1.5, 3)],
  ]),
  at(4, 2.5),
  [-2, 1],
  -0.61,
);

// A provider error is not evidence that a polygon merely rounded flat.
// Refuse the handoff and keep its time owed until the provider recovers.
{
  const region = new Region(stock, [
    [at(0, 0), at(6, 0), at(6, 1), at(2.1, 4.9), at(0, 7)],
  ]);
  const pattern = junction(region, at(1, 1), [1, 0]);
  const failure = Error("polygon provider failed");
  let fail = false,
    called = false;
  class Polygon extends R.ConvexPolygon {
    override intoRaw() {
      if (fail) {
        called = true;
        throw failure;
      }
      return super.intoRaw();
    }
  }
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
  const name = Symbol();
  const [state, port] = result(
    w.edit((d) =>
      assembly(
        d,
        { ...R, ConvexPolygon: Polygon },
        {
          gravity: { x: 0, y: 0 },
          bodies: [
            {
              id: name,
              x: 0,
              y: 0,
              shape: { kind: "plate", region, metresPerUnit: 1 },
              motion: { kind: "dynamic", density: 1 },
            },
          ],
        },
      ),
    ),
  );
  const read = () => result(w.read(state));
  const id = read().member(name)!,
    split = onCarrier(id, pattern);
  result(
    w.edit((d) => d.submit(port, "break", separating(split), captureLoad)),
  );
  const before = read();
  fail = true;
  const refused = w.time.elapse({ unit: "host ms", value: 13 });
  check(
    !refused.accepted &&
      called &&
      "error" in refused &&
      refused.error === failure &&
      read() === before,
    "provider failure is preserved without retiring the donor",
  );
  fail = false;
  result(w.time.elapse({ unit: "host ms", value: 0 }));
  check(
    !read().get(id) &&
      w.time.tick.value === 1 &&
      w.time.remainder.decimal === "3",
    "retry pays the original interval",
  );
  result(w.dispose());
}
