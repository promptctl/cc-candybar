import {
  accepted,
  acceleratedFlight,
  ballistic,
  captureGrainAcceleration,
  captureGrainImpulse,
  captureLaunch,
  cohesion,
  createTimedWorld,
  discs,
  emitter,
  flight,
  interact,
  interactingFlight,
  PackedGrains,
  separation,
  stockedFlight,
  type CohesionOptions,
  type Flight,
  type GrainImpulse,
  type GrainRows,
  type Launch,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const ms = (value: number) => ({ unit: "simulation ms" as const, value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const kg = { unit: "kg" as const, value: 1 };
const acceleration = (x: number, y: number) => ({
  frame: "world" as const,
  x: { unit: "m/s²" as const, value: x },
  y: { unit: "m/s²" as const, value: y },
});
const law = ballistic(acceleration(0, 0));
const launch = (number: number, x: number, y = 0, vx = 0, vy = 0): Launch => ({
  number,
  at: { frame: "world", x, y },
  velocity: { frame: "world", xPerSecond: vx, yPerSecond: vy },
});
// Visit rows in the opposite order to the packed provider.
class ReversedRows implements GrainRows {
  constructor(private readonly rows = new PackedGrains()) {}
  copy() {
    return new ReversedRows(this.rows.copy());
  }
  get(name: number, into?: { x: number; y: number }) {
    return this.rows.get(name, into);
  }
  put(name: number, x: number, y: number) {
    this.rows.put(name, x, y);
  }
  remove(name: number) {
    this.rows.remove(name);
  }
  visit(read: (name: number, x: number, y: number) => void) {
    const rows: Array<readonly [number, number, number]> = [];
    this.rows.visit((name, x, y) => rows.push([name, x, y]));
    for (const [name, x, y] of rows.reverse()) read(name, x, y);
  }
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

// Count calls at the public row seam, including reads made while proposing a
// rejected interval. Reverse visits to keep packed order out of the result.
for (const linked of [false, true])
  for (const n of [108, 216]) {
    const cost = { reads: 0, visits: 0, writes: 0, copies: 0 };
    class Rows implements GrainRows {
      constructor(private readonly rows = new PackedGrains()) {}
      copy() {
        cost.copies++;
        return new Rows(this.rows.copy());
      }
      get(name: number, into?: { x: number; y: number }) {
        cost.reads++;
        return this.rows.get(name, into);
      }
      put(name: number, x: number, y: number) {
        cost.writes++;
        this.rows.put(name, x, y);
      }
      remove(name: number) {
        cost.writes++;
        this.rows.remove(name);
      }
      visit(read: (name: number, x: number, y: number) => void) {
        const rows: Array<readonly [number, number, number]> = [];
        this.rows.visit((name, x, y) => {
          cost.visits++;
          rows.push([name, x, y]);
        });
        for (const [name, x, y] of rows.reverse()) read(name, x, y);
      }
    }
    const w = createTimedWorld(Symbol(), ms(125));
    const make = () =>
      result(
        w.edit((d) =>
          interactingFlight(d, Symbol(), law, { mass: kg }, new Rows()),
        ),
      );
    const a = make(),
      b = linked ? make() : a;
    if (linked)
      result(
        w.edit((d) => {
          interact(d, a, b, cohesion());
        }),
      );
    else result(cohesion(w, a));
    const grains = Array.from({ length: n }, (_, i) =>
      launch(i, i % 2, 5 * Math.floor(i / 2)),
    );
    result(
      w.set(a[0], {
        kind: "emit",
        grains: linked ? grains.filter((p) => p.number % 2 === 0) : grains,
      }),
    );
    if (linked)
      result(
        w.set(b[0], {
          kind: "emit",
          grains: grains.filter((p) => p.number % 2 === 1),
        }),
      );
    result(w.time.advance(1));
    function reset() {
      cost.reads = cost.visits = cost.writes = cost.copies = 0;
    }
    function localWork(label: string) {
      check(
        cost.reads < 40 &&
          cost.visits === 0 &&
          cost.writes <= 4 &&
          cost.copies <= 2,
        `${label} ${linked ? "linked" : "local"} ${n}: ${JSON.stringify(cost)}`,
      );
    }
    reset();
    result(w.time.advance(360000));
    check(!Object.values(cost).some(Boolean), "sleep has no row work");
    const id = result(w.read(b[0])).member(1)!;
    result(
      w.edit((d) =>
        d.submit(
          b[2],
          "drive",
          { id, value: acceleration(16, 0) },
          captureGrainAcceleration,
        ),
      ),
    );
    reset();
    result(w.time.advance(1));
    localWork("drive");
    particle(result(w.read(b[0])), 1, 1.125, 0, 2, 0);
    const [guard] = result(
      w.edit(
        (d) =>
          [
            d.connect(
              [
                {
                  role: "grain",
                  accepts: (f: Flight) => f.get(f.member(1)!)?.x === 1.125,
                },
              ] as const,
              { grain: b[0] },
            ),
          ] as const,
      ),
    );
    reset();
    const refused = w.time.elapse(host(142));
    check(
      !refused.accepted && !refused.transfers.length,
      "vetoed spatial update",
    );
    localWork("veto");
    result(w.withdraw(guard));
    reset();
    const retry = w.time.elapse(host(0));
    result(retry);
    localWork("retry");
    check(paid(retry).length === 1, "retry pays only the nearby pair");
    particle(result(w.read(a[0])), 0, 0.0703125, 0, 0.5625, 0);
    particle(result(w.read(b[0])), 1, 1.3046875, 0, 1.4375, 0);
    check(w.time.remainder.decimal === "17", "spatial retry retains time");
    result(w.dispose());
  }

// Retiring a cancelling neighbour must wake the remaining spring.
{
  const s = setup(100);
  result(
    cohesion(s.w, s.a, {
      pull: { unit: "N/m", value: 2 },
      push: { unit: "N/m", value: 4 },
    }),
  );
  s.emit(s.a, [launch(0, 0), launch(1, 0.75), launch(2, 1.5)]);
  result(s.w.time.advance(1));
  const id = s.read(s.a).member(2)!;
  result(s.w.set(s.a[0], { kind: "retire", id }));
  const r = s.w.time.advance(1);
  result(r);
  check(paid(r).length === 1, "retirement wakes remaining pair");
  result(s.w.dispose());
}

// A saved public receipt is an ordinary impulse, even when replayed through
// the paired route after the original spring was removed.
for (const shape of ["saved", "spread", "proxy"] as const) {
  const s = setup(100);
  const options = {
    pull: { unit: "N/m", value: 20 },
    push: { unit: "N/m", value: 20 },
  } as const;
  s.emit(s.a, [launch(1, 0)]);
  s.emit(s.b, [launch(2, 1.25)]);
  const old = s.link(s.a, s.b, options);
  const first = s.w.time.advance(1);
  result(first);
  const saved = paid(first)[0] as GrainImpulse;
  near(saved.x, -0.5, "saved spring");
  check(Reflect.ownKeys(saved).length === 6, "receipt has public fields only");
  result(s.w.withdraw(old));
  s.link(s.a, s.b, options);
  const replay =
    shape === "saved"
      ? saved
      : shape === "spread"
        ? { ...saved }
        : new Proxy(saved, {
            get(target, key, receiver) {
              if (
                !["from", "to", "frame", "unit", "x", "y"].includes(String(key))
              )
                throw Error(`unexpected impulse field ${String(key)}`);
              return Reflect.get(target, key, receiver);
            },
          });
  result(
    s.w.edit((d) => {
      d.transferEach(
        { from: s.a[3], to: s.b[3] },
        { source: "replay", decide: () => "finish" },
        () => [replay],
        [0],
        [accepted(s.a[0], (f) => f, Object.is)],
        () => true,
        captureGrainImpulse,
      );
    }),
  );
  const next = s.w.time.advance(1);
  result(next);
  particle(s.read(s.a), 1, 0.16, 0, 1.1, 0);
  particle(s.read(s.b), 2, 1.09, 0, -1.1, 0);
  result(s.w.dispose());
}
function near(actual: number | undefined, expected: number, label: string) {
  check(
    actual !== undefined && Math.abs(actual - expected) < 2e-9,
    `${label}: expected ${expected}, got ${actual}`,
  );
}
function particle(
  f: Flight,
  number: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
) {
  const id = f.member(number);
  check(id, `missing grain ${number}`);
  near(f.get(id)?.x, x, "x");
  near(f.get(id)?.y, y, "y");
  near(f.velocity(id)?.xPerSecond, vx, "vx");
  near(f.velocity(id)?.yPerSecond, vy, "vy");
}
function setup(step: number, unequal = false, reversed = false) {
  const w = createTimedWorld(Symbol(), ms(step));
  const make = () =>
    result(
      w.edit((d) =>
        interactingFlight(
          d,
          Symbol(),
          law,
          {
            mass: unequal
              ? (p) => ({ unit: "kg", value: p.number === 1 ? 2 : 1 })
              : kg,
          },
          reversed ? new ReversedRows() : new PackedGrains(),
        ),
      ),
    );
  const a = make(),
    b = make();
  const emit = (f: typeof a, grains: Launch[]) =>
    result(w.set(f[0], { kind: "emit", grains }));
  const read = (f: typeof a) => result(w.read(f[0]));
  const link = (
    first: typeof a,
    second: typeof a,
    options: CohesionOptions = {},
  ) =>
    result(
      w.edit((d) => [interact(d, first, second, cohesion(options))] as const),
    )[0];
  return { w, make, a, b, emit, read, link };
}
function paid(report: {
  transfers: ReadonlyArray<{ source: string; amount: unknown }>;
}) {
  return report.transfers
    .filter((t) => t.source === "grain interaction")
    .map((t) => t.amount as { x: number; y: number });
}

// A finite payment must survive an overflowing force or relative speed.
// Exercise both link directions and both row orders at the public boundary.
for (const reversed of [false, true])
  for (const mode of ["local", "forward", "backward"] as const) {
    const m = Number.MAX_VALUE;
    const cases = [
      { d: 1.5, a: -m, b: m, damping: 0, expected: -0.2 },
      { d: 1, a: -m, b: m, damping: 0.25, expected: -0.05 },
      { d: 1, a: 0, b: m, damping: 2, expected: -0.2 },
      { d: m / 2, a: 0, b: 0, damping: 2, expected: -0.2 },
    ];
    for (const { d, a: av, b: bv, damping, expected } of cases) {
      const w = createTimedWorld(Symbol(), ms(100));
      const make = () =>
        result(
          w.edit((edit) =>
            interactingFlight(
              edit,
              Symbol(),
              law,
              { mass: kg },
              reversed ? new ReversedRows() : new PackedGrains(),
            ),
          ),
        );
      const a = make(),
        b = mode === "local" ? a : make();
      const options = {
        reach: { unit: "m", value: d > 2 ? m : 2 },
        damping: { unit: "N s/m", value: damping },
      } as const;
      if (mode === "local") result(cohesion(w, a, options));
      else
        result(
          w.edit((edit) => {
            interact(
              edit,
              mode === "forward" ? a : b,
              mode === "forward" ? b : a,
              cohesion(options),
            );
          }),
        );
      const launches = [launch(0, 0, 0, av), launch(1, d, 0, bv)];
      result(
        w.set(a[0], {
          kind: "emit",
          grains: mode === "local" ? launches : [launches[0]!],
        }),
      );
      if (mode !== "local")
        result(w.set(b[0], { kind: "emit", grains: [launches[1]!] }));
      const tick = w.time.advance(1);
      result(tick);
      const id = result(w.read(b[0])).member(1)!;
      const receipts = paid(tick) as GrainImpulse[];
      check(receipts.length === 1, "one finite payment");
      const receipt = receipts[0]!;
      near(
        (receipt.to === id ? receipt.x : -receipt.x) / (d === 1.5 ? 1 : m),
        expected,
        "scaled payment on B",
      );
      near(receipt.y, 0, "axial payment");
      result(w.dispose());
    }
  }

// The original displacement preserves exact tangency even at large speeds.
for (const speed of [1, 2 ** 51]) {
  const s = setup(125);
  result(
    cohesion(s.w, s.a, {
      spacing: { unit: "m", value: 5 },
      reach: { unit: "m", value: 6 },
    }),
  );
  s.emit(s.a, [launch(0, 0), launch(1, 3, 4, 4 * speed, -3 * speed)]);
  const tick = s.w.time.advance(1);
  result(tick);
  check(paid(tick).length === 0, "exact tangent has no payment");
  particle(s.read(s.a), 0, 0, 0, 0, 0);
  result(s.w.dispose());
}

// The rest length must also stay exact for non-axis Pythagorean bearings.
for (const [x, y, length] of [
  [5, 12, 13],
  [8, 15, 17],
  [7, 24, 25],
  [45, 108, 117],
  [99, 20, 101],
] as const)
  for (const scale of [1, 2 ** 51])
    for (const radial of [false, true]) {
      const s = setup(125);
      result(
        cohesion(s.w, s.a, {
          spacing: { unit: "m", value: length * scale },
          reach: { unit: "m", value: (length + 1) * scale },
        }),
      );
      const epsilon = radial ? 2 ** -40 : 0;
      const vx = y + epsilon * x,
        vy = -x + epsilon * y;
      s.emit(s.a, [launch(0, 0), launch(1, x * scale, y * scale, vx, vy)]);
      const tick = s.w.time.advance(1);
      result(tick);
      const receipt = paid(tick)[0];
      if (!radial) check(!receipt, "Pythagorean tangent has no payment");
      else {
        const speed = (x * (vx - y) + y * (vy + x)) / length;
        const expected = -2 * speed * 0.125;
        check(
          !!receipt &&
            Math.abs(receipt.x / ((expected * x) / length) - 1) < 1e-12 &&
            Math.abs(receipt.y / ((expected * y) / length) - 1) < 1e-12,
          "small radial motion survives a Pythagorean tangent",
        );
      }
      result(s.w.dispose());
    }
// A length can round to the rest length while its squared distance still
// contains a real extension.
{
  const s = setup(125);
  result(cohesion(s.w, s.a));
  s.emit(s.a, [launch(0, 0), launch(1, 1, 2 ** -27)]);
  const tick = s.w.time.advance(1);
  result(tick);
  const receipt = paid(tick)[0];
  check(
    !!receipt && Math.abs(receipt.x / -(2 ** -56) - 1) < 1e-12,
    "small extension survives a rounded length",
  );
  result(s.w.dispose());
}
{
  const s = setup(125);
  result(cohesion(s.w, s.a));
  s.emit(s.a, [launch(0, -(2 ** -54)), launch(1, 1)]);
  const tick = s.w.time.advance(1);
  result(tick);
  const receipt = paid(tick)[0];
  check(
    !!receipt && Math.abs(receipt.x / -(2 ** -55) - 1) < 1e-12,
    "extension uses both original positions",
  );
  result(s.w.dispose());
}
{
  const s = setup(125),
    speed = 2 ** 51;
  result(
    cohesion(s.w, s.a, {
      spacing: { unit: "m", value: 5 },
      reach: { unit: "m", value: 6 },
    }),
  );
  s.emit(s.a, [launch(0, 0), launch(1, 3, 4, 4 * speed + 2, -3 * speed)]);
  const tick = s.w.time.advance(1);
  result(tick);
  const receipt = paid(tick)[0];
  near(receipt?.x, -0.18, "small radial component x");
  near(receipt?.y, -0.24, "small radial component y");
  result(s.w.dispose());
}

// A genuinely unrepresentable payment refuses publication and retains time.
{
  const w = createTimedWorld(Symbol(), ms(100));
  const f = result(
    w.edit((edit) =>
      interactingFlight(edit, Symbol(), law, {
        mass: { unit: "kg", value: 10 },
      }),
    ),
  );
  const spring = result(
    cohesion(w, f, { damping: { unit: "N s/m", value: 16 } }),
  );
  result(
    w.set(f[0], {
      kind: "emit",
      grains: [launch(0, 0), launch(1, 1, 0, Number.MAX_VALUE)],
    }),
  );
  const refused = w.time.elapse(host(100));
  check(
    !refused.accepted && paid(refused).length === 0,
    "unrepresentable payment refuses",
  );
  result(spring.stop());
  result(w.time.elapse(host(0)));
  const frame = result(w.read(f[0]));
  near(
    frame.get(frame.member(1)!)!.x / Number.MAX_VALUE,
    0.1,
    "owed time advances after removal",
  );
  result(w.dispose());
}

// Omitted and undefined quantities use the defaults; an explicit zero is a
// different law. Each installation must remain removable through its handle.
for (const mode of ["omitted", "undefined", "zero"] as const) {
  const s = setup(100);
  s.emit(s.a, [launch(0, 0), launch(1, 1.5)]);
  const installed = result(
    mode === "omitted"
      ? cohesion(s.w, s.a)
      : cohesion(s.w, s.a, {
          pull: mode === "zero" ? { unit: "N/m", value: 0 } : undefined,
        }),
  );
  result(s.w.time.advance(1));
  const speed = mode === "zero" ? 0 : 0.2;
  particle(s.read(s.a), 0, speed * 0.1, 0, speed, 0);
  particle(s.read(s.a), 1, 1.5 - speed * 0.1, 0, -speed, 0);
  result(installed.stop());
  result(s.w.time.advance(1));
  particle(s.read(s.a), 0, speed * 0.2, 0, speed, 0);
  result(s.w.dispose());
}

// The radial force ignores tangential speed, and unilateral laws clamp the
// complete force after damping. The two step sizes approach the same rest state.
for (const [distance, vx, vy, pull, push, expected] of [
  [1.5, 0, 0, 4, 4, -0.2],
  [0.5, 0, 0, 4, 4, 0.2],
  [1, 1, 0, 4, 4, -0.2],
  [1, 0, 3, 4, 4, 0],
  [1, 1, 0, 0, 4, 0],
  [0.5, -4, 0, 4, 0, 0],
] as const) {
  const s = setup(100);
  result(
    cohesion(s.w, s.a, {
      pull: { unit: "N/m", value: pull },
      push: { unit: "N/m", value: push },
    }),
  );
  s.emit(s.a, [launch(0, 0), launch(1, distance, 0, vx, vy)]);
  const tick = s.w.time.advance(1);
  result(tick);
  const payment = paid(tick)[0] as GrainImpulse | undefined;
  // Local pairs are ordered 0 -> 1; the receipt is the impulse on #1.
  near(payment?.x ?? 0, expected, "radial impulse");
  near(payment?.y ?? 0, 0, "no tangential impulse");
  result(s.w.dispose());
}
for (const step of [10, 5]) {
  const s = setup(step);
  const local = result(cohesion(s.w, s.a));
  s.emit(s.a, [launch(0, 0), launch(1, 1.5)]);
  result(s.w.time.advance(4000 / step));
  const f = s.read(s.a),
    a = f.member(0)!,
    b = f.member(1)!;
  check(
    Math.abs(f.get(b)!.x - f.get(a)!.x - 1) < 0.001 &&
      Math.abs(f.velocity(b)!.xPerSecond - f.velocity(a)!.xPerSecond) < 0.001,
    "stable decay approaches rest",
  );
  result(local.stop());
  const coast = s.w.time.advance(1);
  result(coast);
  check(!paid(coast).length, "stopped spring has no further payment");
  result(s.w.dispose());
}

// A newly connected zero-force link still counts the sleeping link at the
// shared centre, even with duplicate display numbers in separate populations.
{
  const s = setup(100),
    c = s.make();
  const options = {
    reach: { unit: "m", value: 1.5 },
    pull: { unit: "N/m", value: 20 },
    push: { unit: "N/m", value: 20 },
  } as const;
  s.emit(s.a, [launch(1, 0)]);
  s.emit(s.b, [launch(1, 1)]);
  const first = s.link(s.a, s.b, options);
  result(s.w.time.advance(1));
  check(!s.w.time.wake, "zero-force link sleeps");
  result(s.w.time.advance(360000));
  s.emit(c, [launch(1, -1)]);
  s.link(c, s.a, options);
  const denied = s.w.time.elapse(host(100));
  check(
    !denied.accepted && !denied.transfers.length,
    "two zero-force routes overload",
  );
  result(s.w.withdraw(first));
  result(s.w.time.elapse(host(0)));
  result(s.w.dispose());
}

// Spring kicks precede the existing swept disc solve in the same interval.
{
  const s = setup(100);
  result(cohesion(s.w, s.a));
  result(
    discs(s.w, s.a, { radius: { unit: "m", value: 0.125 }, restitution: 1 }),
  );
  s.emit(s.a, [launch(0, 0, 0, 1), launch(1, 0.25, 0, -1)]);
  const tick = s.w.time.advance(1);
  result(tick);
  check(
    paid(tick).length === 1 &&
      tick.transfers.some((t) => t.source === "disc impact"),
    "spring and impact compose",
  );
  particle(s.read(s.a), 0, -0.03, 0, -0.3, 0);
  particle(s.read(s.a), 1, 0.28, 0, 0.3, 0);
  result(s.w.dispose());
}

// Custom providers retain their original narrow property contract.
for (const linked of [false, true]) {
  const s = setup(100);
  const custom = new Proxy(
    {
      range: { unit: "m", value: 2 } as const,
      impulse: () => ({ frame: "world", unit: "N s", x: 0.25, y: 0 }) as const,
    },
    {
      get(target, key, receiver) {
        if (key !== "range" && key !== "impulse")
          throw Error(`unexpected rule field ${String(key)}`);
        return Reflect.get(target, key, receiver);
      },
      getOwnPropertyDescriptor(target, key) {
        if (typeof key === "symbol")
          throw Error(`private rule field ${String(key)}`);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    },
  );
  if (linked)
    result(
      s.w.edit((d) => {
        interact(d, s.a, s.b, custom);
      }),
    );
  const f = linked
    ? undefined
    : result(
        s.w.edit((d) =>
          interactingFlight(d, Symbol(), law, {
            mass: kg,
            interaction: custom,
          }),
        ),
      );
  s.emit(f ?? s.a, linked ? [launch(0, 0)] : [launch(0, 0), launch(1, 1)]);
  if (linked) s.emit(s.b, [launch(1, 1)]);
  const tick = s.w.time.advance(1);
  result(tick);
  check(paid(tick).length === 1, "custom rule remains usable");
  result(s.w.dispose());
}

// A pair that enters reach at rest can overload a previously quiet centre.
{
  const s = setup(125);
  const local = result(cohesion(s.w, s.a));
  s.emit(s.a, [launch(0, 0), launch(1, 1), launch(2, -2, 0, 16)]);
  const id = s.read(s.a).member(2)!;
  result(
    s.w.edit((d) =>
      d.submit(
        s.a[2],
        "brake",
        { id, value: acceleration(-128, 0) },
        captureGrainAcceleration,
      ),
    ),
  );
  result(s.w.time.advance(1));
  particle(s.read(s.a), 2, -1, 0, 0, 0);
  for (const edit of [false, true]) {
    const denied = s.w.time.elapse(host(edit ? 0 : 142));
    check(!denied.accepted, "entering pair overloads the centre");
    if (!edit) s.emit(s.a, [launch(33, 50)]);
  }
  result(local.stop());
  result(s.w.time.elapse(host(0)));
  result(s.w.dispose());
}

// A refused linked interval remains refused through retries and unrelated
// edits. Removing either actual link releases the owed interval.
for (const split of [false, true])
  for (const edit of ["none", "centre", "leaf"] as const) {
    const s = setup(100),
      c = s.make();
    const options = {
      reach: { unit: "m", value: 1.5 },
      pull: { unit: "N/m", value: 20 },
      push: { unit: "N/m", value: 20 },
    } as const;
    s.emit(s.a, [launch(0, 0)]);
    s.emit(s.b, split ? [launch(1, 1)] : [launch(1, 1), launch(2, -1)]);
    if (split) s.emit(c, [launch(2, -1)]);
    const first = s.link(s.a, s.b, options);
    if (split) s.link(c, s.a, options);
    const denied = s.w.time.elapse(host(113));
    check(
      !denied.accepted && !denied.transfers.length,
      "linked overload refuses",
    );
    if (edit === "centre") s.emit(s.a, [launch(33, -9)]);
    if (edit === "leaf") s.emit(s.b, [launch(33, 90)]);
    const again = s.w.time.elapse(host(0));
    check(
      !again.accepted &&
        !again.transfers.length &&
        s.w.time.backlog === 1 &&
        s.w.time.remainder.decimal === "13",
      "retry preserves bound",
    );
    result(s.w.withdraw(first));
    result(s.w.time.elapse(host(0)));
    result(s.w.dispose());
  }

// A stationary disc support balances the spring once and sleeps. Removing
// either cause wakes the remaining cause without repeating impacts forever.
for (const stop of ["disc", "spring"] as const) {
  const s = setup(100);
  const spring = result(cohesion(s.w, s.a));
  const contact = result(
    discs(s.w, s.a, { radius: { unit: "m", value: 0.75 }, restitution: 0 }),
  );
  s.emit(s.a, [launch(0, 0), launch(1, 1.5)]);
  const first = s.w.time.advance(1);
  result(first);
  check(
    paid(first).length === 1 &&
      first.transfers.some(
        (t) => t.source === "disc support" || t.source === "disc impact",
      ),
    "spring and support balance",
  );
  check(!s.w.time.wake, "balanced contact sleeps");
  const idle = s.w.time.advance(20);
  result(idle);
  check(!idle.transfers.length, "stationary support does not repeat");
  if (stop === "disc") result(contact.stop());
  else result(spring.stop());
  const next = s.w.time.advance(1);
  result(next);
  particle(
    s.read(s.a),
    0,
    stop === "disc" ? 0.02 : 0,
    0,
    stop === "disc" ? 0.2 : 0,
    0,
  );
  particle(
    s.read(s.a),
    1,
    stop === "disc" ? 1.48 : 1.5,
    0,
    stop === "disc" ? -0.2 : 0,
    0,
  );
  result(s.w.dispose());
}

// Scale the bearing before normalizing, and ignore an overflowing tangent.
for (const q of [2 ** -500, Number.MIN_VALUE]) {
  const s = setup(125);
  result(cohesion(s.w, s.a));
  s.emit(s.a, [launch(0, 0), launch(1, q, q)]);
  const tick = s.w.time.advance(1);
  result(tick);
  const p = paid(tick)[0]!;
  near(Math.hypot(p.x, p.y), 0.5, "unit diagonal impulse");
  near(p.x, 0.5 / Math.sqrt(2), "diagonal component");
  result(s.w.dispose());
}
{
  const s = setup(125);
  result(cohesion(s.w, s.a));
  s.emit(s.a, [
    launch(0, 0, 0, 0, Number.MAX_VALUE),
    launch(1, 0, 0, 0, -Number.MAX_VALUE),
  ]);
  const tick = s.w.time.advance(1);
  result(tick);
  near(paid(tick)[0]?.x, 0.5, "coincident normal");
  near(paid(tick)[0]?.y, 0, "ignored tangent");
  result(s.w.dispose());
}

// Four individually stable routes overload the centre at 200 ms. The same
// routes at 50 ms resample the damper and converge in either registration order.
for (const step of [200, 50])
  for (const split of [false, true]) {
    const s = setup(step);
    const leaves = split ? [s.b, s.make(), s.make(), s.make()] : [s.b];
    s.emit(s.a, [launch(0, 0)]);
    if (split) for (const leaf of leaves) s.emit(leaf, [launch(1, 1.001)]);
    else
      s.emit(
        s.b,
        [1, 2, 3, 4].map((n) => launch(n, 1.001)),
      );
    const links = leaves.map((leaf, i) =>
      split && i % 2 ? s.link(leaf, s.a) : s.link(s.a, leaf),
    );
    const first = s.w.time.elapse(host(step + 13));
    if (step === 200) {
      check(
        !first.accepted && !first.transfers.length && s.w.time.backlog === 1,
        "four springs refuse",
      );
      if (split) for (const link of links.slice(1)) result(s.w.withdraw(link));
      else
        for (const number of [2, 3, 4])
          result(
            s.w.set(s.b[0], {
              kind: "retire",
              id: s.read(s.b).member(number)!,
            }),
          );
      result(s.w.time.elapse(host(0)));
      particle(s.read(s.a), 0, 0.00016, 0, 0.0008, 0);
      check(
        s.w.time.remainder.decimal === "13",
        "refused interval keeps its remainder",
      );
    } else {
      result(first);
      const impulses = [paid(first)];
      for (let i = 0; i < 3; i++) {
        const tick = s.w.time.advance(1);
        result(tick);
        impulses.push(paid(tick));
      }
      const expected = [-0.0002, -0.00009, -0.0000305, 0.000000775];
      for (let i = 0; i < 4; i++) {
        check(impulses[i]!.length === 4, "four signed payments per step");
        for (const p of impulses[i]!) {
          const payment = p as GrainImpulse;
          const centre = s.read(s.a).member(0);
          near(
            payment.to === centre ? -payment.x : payment.x,
            expected[i]!,
            "resampled leaf impulse",
          );
        }
      }
      const centreX = (4 * (1.001 - 1.00071744375)) / 5;
      particle(s.read(s.a), 0, centreX, 0, 0.0012789, 0);
      for (const leaf of leaves)
        for (const number of split ? [1] : [1, 2, 3, 4])
          particle(
            s.read(leaf),
            number,
            centreX + 1.00071744375,
            0,
            -0.000319725,
            0,
          );
    }
    result(s.w.dispose());
  }

// A refused mixed neighborhood keeps the unrelated drive and birth queued.
{
  const s = setup(100);
  const options = {
    reach: { unit: "m", value: 1.5 },
    pull: { unit: "N/m", value: 20 },
    push: { unit: "N/m", value: 20 },
  } as const;
  result(cohesion(s.w, s.a, options));
  s.emit(s.a, [launch(0, -1.2), launch(1, 0)]);
  s.emit(s.b, [launch(2, 1)]);
  const link = s.link(s.a, s.b, options);
  const centre = s.read(s.a).member(1)!;
  result(
    s.w.edit((d) => {
      d.submit(
        s.a[2],
        "drive",
        { id: centre, value: acceleration(0, 2) },
        captureGrainAcceleration,
      );
      d.submit(s.a[1], "birth", launch(3, -3, 0, 1), (x) => x);
    }),
  );
  const refused = s.w.time.elapse(host(113));
  check(!refused.accepted && !refused.transfers.length, "mixed bound refuses");
  result(s.w.withdraw(link));
  result(s.w.time.elapse(host(0)));
  particle(s.read(s.a), 1, -0.04, 0.01, -0.4, 0.2);
  particle(s.read(s.a), 3, -3, 0, 1, 0);
  check(s.w.time.remainder.decimal === "13", "retry preserves remainder");
  result(s.w.dispose());
}

// Local and linked routes use the same sample and signed radial impulse.
for (const linked of [false, true]) {
  for (const reversed of [false, true]) {
    const s = setup(100, true);
    const link = linked
      ? s.link(reversed ? s.b : s.a, reversed ? s.a : s.b, {
          pull: { unit: "N/m", value: 8 },
        })
      : undefined;
    // Local defaults use 4 N/m, so install the same law for this oblique control.
    const installed = linked
      ? undefined
      : result(cohesion(s.w, s.a, { pull: { unit: "N/m", value: 8 } }));
    s.emit(
      s.a,
      linked
        ? [launch(1, 0, 0, 1, -1)]
        : [launch(1, 0, 0, 1, -1), launch(2, 0.75, 1, 0.5, 0)],
    );
    if (linked) s.emit(s.b, [launch(2, 0.75, 1, 0.5, 0)]);
    const aid = s.read(s.a).member(1)!;
    result(
      s.w.edit((d) =>
        d.submit(
          s.a[2],
          "external",
          { id: aid, value: acceleration(0, 2) },
          captureGrainAcceleration,
        ),
      ),
    );
    const step = s.w.time.advance(1);
    result(step);
    check(paid(step).length === 1, "one oblique spring");
    particle(s.read(s.a), 1, 0.109, -0.078, 1.09, -0.68);
    particle(s.read(linked ? s.b : s.a), 2, 0.782, 0.976, 0.32, -0.24);
    if (link) result(s.w.withdraw(link));
    if (installed) result(installed.stop());
    result(s.w.time.advance(1));
    particle(s.read(s.a), 1, 0.218, -0.146, 1.09, -0.68);
    particle(s.read(linked ? s.b : s.a), 2, 0.814, 0.952, 0.32, -0.24);
    result(s.w.dispose());
  }
}

// Strict reach uses the original coordinates, including a separation that
// rounds to the boundary. The linked direction is from the declared endpoint.
for (const [x, expected] of [
  [2 ** -54, -0.4],
  [0, 0],
  [-(2 ** -54), 0],
] as const) {
  const s = setup(100);
  s.emit(s.a, [launch(7, x)]);
  s.emit(s.b, [launch(1, 2)]);
  s.link(s.a, s.b);
  const r = s.w.time.advance(1);
  result(r);
  near(paid(r)[0]?.x ?? 0, expected, "strict reach");
  result(s.w.dispose());
}
{
  const s = setup(100);
  s.emit(s.a, [launch(7, 0)]);
  s.emit(s.b, [launch(1, 0)]);
  s.link(s.a, s.b);
  const r = s.w.time.advance(1);
  result(r);
  near(paid(r)[0]?.x, 0.4, "coincident declared direction");
  result(s.w.dispose());
}

// The exact inclusive screen uses the original millisecond step.
for (const [step, k, c] of [
  [100, 100, 0],
  [100, 40, 3],
  [200, 25, 0],
  [50, 160, 6],
] as const)
  for (const offset of [-1, 0, 1])
    for (const linked of [false, true]) {
      const s = setup(step);
      const options: CohesionOptions = {
        pull: { unit: "N/m", value: k + offset },
        push: { unit: "N/m", value: k + offset },
        damping: { unit: "N s/m", value: c },
      };
      if (linked) s.link(s.a, s.b, options);
      else result(cohesion(s.w, s.a, options));
      s.emit(s.a, linked ? [launch(1, 0)] : [launch(1, 0), launch(2, 1.01)]);
      if (linked) s.emit(s.b, [launch(2, 1.01)]);
      const r = s.w.time.advance(1);
      check(
        r.accepted === offset <= 0,
        `inclusive screen ${step}, ${k + offset}, ${c}`,
      );
      result(s.w.dispose());
    }

// A stopped grain that just entered reach needs another evaluation.
{
  const s = setup(125);
  result(cohesion(s.w, s.a));
  s.emit(s.a, [launch(0, 0), launch(1, 2.125, 0, -4)]);
  const id = s.read(s.a).member(1)!;
  result(
    s.w.edit((d) =>
      d.submit(
        s.a[2],
        "drive",
        { id, value: acceleration(32, 0) },
        captureGrainAcceleration,
      ),
    ),
  );
  result(s.w.time.advance(1));
  particle(s.read(s.a), 1, 1.875, 0, 0, 0);
  const next = s.w.time.advance(1);
  result(next);
  check(paid(next).length === 1, "wake on entering reach");
  particle(s.read(s.a), 0, 0.0546875, 0, 0.4375, 0);
  result(s.w.dispose());
}

// A zero-force spring contributes to the bound when another route arrives.
for (const stopLocal of [false, true])
  for (const reverse of [false, true]) {
    const s = setup(125);
    const local = result(cohesion(s.w, s.a));
    const link = s.link(reverse ? s.b : s.a, reverse ? s.a : s.b);
    s.emit(s.a, [launch(0, 0), launch(1, 1)]);
    result(s.w.time.advance(1));
    s.emit(s.b, [launch(7, -1.125)]);
    const failed = s.w.time.elapse(host(142));
    check(
      !failed.accepted && !failed.transfers.length && s.w.time.backlog === 1,
      "combined bound refuses",
    );
    if (stopLocal) result(local.stop());
    else result(s.w.withdraw(link));
    const retry = s.w.time.elapse(host(0));
    result(retry);
    if (stopLocal) {
      particle(s.read(s.a), 0, -0.0078125, 0, -0.0625, 0);
      particle(s.read(s.b), 7, -1.1171875, 0, 0.0625, 0);
    } else {
      particle(s.read(s.a), 0, 0, 0, 0, 0);
      particle(s.read(s.b), 7, -1.125, 0, 0, 0);
    }
    particle(s.read(s.a), 1, 1, 0, 0, 0);
    check(s.w.time.remainder.decimal === "17", "owed time retained");
    result(s.w.dispose());
  }

// Stopping one local rule wakes the other rule even after cancellation.
{
  const w = createTimedWorld(Symbol(), ms(125));
  const f = result(
    w.edit((d) =>
      interactingFlight(d, Symbol(), law, {
        mass: kg,
        interaction: separation(
          { unit: "m", value: 2 },
          { unit: "N s", value: 0.25 },
        ),
      }),
    ),
  );
  const local = result(cohesion(w, f));
  result(w.set(f[0], { kind: "emit", grains: [launch(0, 0), launch(1, 1.5)] }));
  result(w.time.advance(1));
  check(!w.time.wake, "balanced rules sleep");
  result(local.stop());
  const r = w.time.advance(1);
  result(r);
  check(paid(r).length === 1, "remaining local rule wakes");
  particle(result(w.read(f[0])), 0, -0.03125, 0, -0.25, 0);
  result(w.dispose());
}

// Moving a middle grain can remove its force while it remains in reach.
// The outer pair must wake even though the middle's resultant was zero.
for (const [spacing, pull, push, damping, ay, middleY] of [
  [1, 2, 4, 1, 384, 3],
  [1.25, 4, 2, 0, 128, 1],
] as const) {
  const s = setup(125);
  result(
    cohesion(s.w, s.a, {
      spacing: { unit: "m", value: spacing },
      pull: { unit: "N/m", value: pull },
      push: { unit: "N/m", value: push },
      damping: { unit: "N s/m", value: damping },
    }),
  );
  s.emit(s.a, [launch(0, 0), launch(1, 0.75), launch(2, 1.5)]);
  result(s.w.time.advance(1));
  check(!s.w.time.wake, "balanced triple sleeps");
  const id = s.read(s.a).member(1)!;
  result(
    s.w.edit((d) =>
      d.submit(
        s.a[2],
        "drive",
        { id, value: acceleration(0, ay) },
        captureGrainAcceleration,
      ),
    ),
  );
  result(s.w.time.advance(1));
  particle(s.read(s.a), 1, 0.75, middleY, 0, ay * 0.125);
  const next = s.w.time.advance(1);
  result(next);
  check(paid(next).length === 1, "outer spring wakes");
  particle(s.read(s.a), 0, 0.015625, 0, 0.125, 0);
  particle(s.read(s.a), 2, 1.484375, 0, -0.125, 0);
  result(s.w.dispose());
}

// A local resultant can be balanced by a separately owned linked spring.
// Either removal must reveal the surviving force after a long sleep.
for (const stopLocal of [false, true])
  for (const reverse of [false, true]) {
    const s = setup(100);
    const options = {
      pull: { unit: "N/m", value: 2 },
      push: { unit: "N/m", value: 4 },
      damping: { unit: "N s/m", value: 2 },
    } as const;
    const local = result(cohesion(s.w, s.a, options));
    s.emit(s.a, [launch(0, 0), launch(1, 0.75)]);
    s.emit(s.b, [launch(2, 1.5)]);
    const link = s.link(reverse ? s.b : s.a, reverse ? s.a : s.b, options);
    result(s.w.time.advance(1));
    check(!s.w.time.wake, "balanced local and linked forces sleep");
    result(s.w.time.advance(360000));
    if (stopLocal) result(local.stop());
    else result(s.w.withdraw(link));
    const next = s.w.time.advance(1);
    result(next);
    check(
      paid(next).length === (stopLocal ? 2 : 1),
      "remaining forces publish",
    );
    particle(
      s.read(s.a),
      0,
      stopLocal ? 0.01 : -0.01,
      0,
      stopLocal ? 0.1 : -0.1,
      0,
    );
    particle(
      s.read(s.a),
      1,
      stopLocal ? 0.74 : 0.76,
      0,
      stopLocal ? -0.1 : 0.1,
      0,
    );
    result(s.w.dispose());
  }

// Ordinary public supplies and captures may reject inspection of private keys.
{
  const s = setup(100);
  s.emit(s.a, [launch(0, 0)]);
  s.emit(s.b, [launch(1, 1.4)]);
  const noSymbols = <T extends object>(value: T): T =>
    new Proxy(value, {
      getOwnPropertyDescriptor(target, key) {
        if (typeof key === "symbol")
          throw Error(`private field ${String(key)}`);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
  const from = s.read(s.a).member(0)!,
    to = s.read(s.b).member(1)!;
  result(
    s.w.edit((d) => {
      d.transferEach(
        { from: s.a[3], to: s.b[3] },
        { source: "ordinary", decide: () => "finish" as const },
        () => [
          { from, to, frame: "world", unit: "N s", x: 0.125, y: 0 } as const,
        ],
        [0],
        [accepted(s.a[0], (f) => f, Object.is)],
        () => true,
        (v) => noSymbols(captureGrainImpulse(v)),
      );
    }),
  );
  result(s.w.time.advance(1));
  particle(s.read(s.a), 0, -0.0125, 0, -0.125, 0);
  particle(s.read(s.b), 1, 1.4125, 0, 0.125, 0);
  const input = result(s.w.install({ id: Symbol(), initial: 8 }));
  result(
    s.w.edit((d) => {
      d.contribute(
        s.a[1],
        noSymbols({ source: "ordinary", decide: () => "once" as const }),
        (n: number) => launch(n, 8),
        ["n"],
        { n: accepted(input) },
        (n) => n,
        captureLaunch,
      );
    }),
  );
  result(s.w.time.advance(1));
  check(s.read(s.a).member(8), "ordinary supply admits a grain");
  result(s.w.dispose());
}

// Every massive flight exposes a paired port, at different tuple positions.
// Local installation uses only its state and launch ports.
for (const kind of [
  "flight",
  "stocked",
  "accelerated",
  "interacting",
] as const) {
  const w = createTimedWorld(Symbol(), ms(125));
  const f =
    kind === "flight"
      ? result(w.edit((d) => flight(d, Symbol(), law, undefined, kg)))
      : kind === "stocked"
        ? result(w.edit((d) => stockedFlight(d, Symbol(), law, undefined, kg)))
        : kind === "accelerated"
          ? result(
              w.edit((d) => acceleratedFlight(d, Symbol(), law, undefined, kg)),
            )
          : result(
              w.edit((d) => interactingFlight(d, Symbol(), law, { mass: kg })),
            );
  const spring = result(cohesion(w, f));
  result(w.set(f[0], { kind: "emit", grains: [launch(0, 0), launch(1, 1.5)] }));
  const first = w.time.advance(1);
  result(first);
  near(paid(first)[0]?.x, -0.25, "massive constructor spring");
  result(spring.stop());
  result(w.time.advance(1));
  particle(result(w.read(f[0])), 0, 0.0625, 0, 0.25, 0);
  result(w.dispose());
}
if (false) {
  const s = setup(125);
  const massless = result(s.w.edit((d) => acceleratedFlight(d, Symbol(), law)));
  // @ts-expect-error A massless flight has no paired impulse port.
  cohesion(s.w, massless);
}

// A stopped component must clear its wake before an unrelated grain moves.
for (const n of [54, 108])
  for (const reversed of [false, true])
    for (const reverseLink of [false, true]) {
      const s = setup(125, false, reversed);
      const options = {
        pull: { unit: "N/m", value: 4 },
        push: { unit: "N/m", value: 4 },
        damping: { unit: "N s/m", value: 1 },
      } as const;
      s.emit(s.a, [
        ...Array.from({ length: n }, (_, i) => launch(i, 0, 5 * i, 0.125)),
        launch(n, 100),
      ]);
      s.emit(
        s.b,
        Array.from({ length: n }, (_, i) => launch(i, 1, 5 * i, 0.125)),
      );
      const short = { ...options, spacing: { unit: "m", value: 0.5 } } as const;
      const long = { ...options, spacing: { unit: "m", value: 1.5 } } as const;
      const a = reverseLink ? s.b : s.a,
        b = reverseLink ? s.a : s.b;
      const link = s.link(a, b, short);
      s.link(a, b, long);
      const pairs = [s.read(s.a), s.read(s.b)];
      result(
        s.w.edit((d) => {
          for (const [index, f] of [s.a, s.b].entries())
            for (let i = 0; i < n; i++)
              d.submit(
                f[2],
                "stop",
                { id: pairs[index]!.member(i)!, value: acceleration(-1, 0) },
                captureGrainAcceleration,
              );
        }),
      );
      result(s.w.time.advance(1));
      result(s.w.time.advance(1));
      result(s.w.time.advance(360000));
      const isolated = s.read(s.a).member(n)!;
      result(
        s.w.edit((d) =>
          d.submit(
            s.a[2],
            "drive",
            { id: isolated, value: acceleration(1, 0) },
            captureGrainAcceleration,
          ),
        ),
      );
      result(s.w.time.advance(1));
      for (let i = 0; i < 3; i++) {
        const tick = s.w.time.advance(1);
        result(tick);
        check(
          paid(tick).length === 0,
          "unrelated drive leaves balanced pairs asleep",
        );
      }
      result(s.w.withdraw(link));
      const tick = s.w.time.advance(1);
      result(tick);
      check(
        paid(tick).length === n,
        "removing one link wakes the surviving pairs",
      );
      result(s.w.dispose());
    }

// A one-shot replay must not select just one side of a balanced component.
for (const amount of [-0.125, 0]) {
  const s = setup(125);
  const options = {
    pull: { unit: "N/m", value: 2 },
    damping: { unit: "N s/m", value: 1 },
  } as const;
  result(cohesion(s.w, s.a, options));
  s.emit(s.a, [launch(0, 0), launch(1, 0.75)]);
  s.emit(s.b, [launch(1, 1.5)]);
  s.link(s.a, s.b, options);
  result(s.w.time.advance(1));
  const from = s.read(s.a).member(0)!,
    to = s.read(s.b).member(1)!;
  result(
    s.w.edit((d) => {
      d.transferEach(
        { from: s.a[3], to: s.b[3] },
        { source: "replay", decide: () => "finish" },
        () => [
          {
            from,
            to,
            frame: "world",
            unit: "N s",
            x: amount,
            y: 0,
          } as GrainImpulse,
        ],
        [0],
        [accepted(s.a[0], (f) => f, Object.is)],
        () => true,
        captureGrainImpulse,
      );
    }),
  );
  result(s.w.time.advance(1));
  particle(s.read(s.a), 0, amount ? 0.015625 : 0, 0, amount ? 0.125 : 0, 0);
  particle(s.read(s.a), 1, 0.75, 0, 0, 0);
  particle(s.read(s.b), 1, amount ? 1.484375 : 1.5, 0, amount ? -0.125 : 0, 0);
  result(s.w.dispose());
}

// The final payment from an expiring life remains valid for its surviving peer.
for (const reverse of [false, true]) {
  const s = setup(125);
  s.emit(s.a, [launch(0, 0)]);
  s.emit(s.b, [launch(1, 1)]);
  s.link(s.a, s.b);
  const sparks = result(emitter(s.w, s.a, { lifetime: ms(125) }));
  result(
    sparks.emit({ frame: "world", x: 10, y: 0 }, 1, {
      frame: "world",
      xPerSecond: 0,
      yPerSecond: 0,
    }),
  );
  result(s.w.time.advance(1));
  const a = s.read(s.a),
    b = s.read(s.b);
  let spark: ReturnType<Flight["member"]>;
  a.visit((id, x) => {
    if (x === 10) spark = id;
  });
  check(spark, "expiring spark is live");
  const peer = b.member(1)!;
  const from = reverse ? peer : spark,
    to = reverse ? spark : peer;
  result(
    s.w.edit((d) => {
      d.transferEach(
        { from: reverse ? s.b[3] : s.a[3], to: reverse ? s.a[3] : s.b[3] },
        { source: "last kick", decide: () => "finish" },
        () => [
          {
            from,
            to,
            frame: "world",
            unit: "N s",
            x: reverse ? -0.125 : 0.125,
            y: 0,
          } as GrainImpulse,
        ],
        [0],
        [accepted(s.a[0], (f) => f, Object.is)],
        () => true,
        captureGrainImpulse,
      );
    }),
  );
  result(s.w.time.advance(1));
  check(!s.read(s.a).get(spark), "spark expires after the kick");
  result(s.w.time.advance(1));
  particle(s.read(s.a), 0, 0.0048828125, 0, 0.0390625, 0);
  particle(s.read(s.b), 1, 1.0263671875, 0, 0.0859375, 0);
  result(s.w.dispose());
}

// Policy changes invalidate linked balances even after intervening edits or
// sparse activity. A refused proposal must keep that invalidation on retry.
for (const reverse of [false, true])
  for (const reinstall of [false, true]) {
    const s = setup(100);
    const options = {
      pull: { unit: "N/m", value: 2 },
      damping: { unit: "N s/m", value: 2 },
    } as const;
    const local = result(cohesion(s.w, s.a, options));
    s.emit(s.a, [launch(0, 0), launch(1, 0.75)]);
    s.emit(s.b, [launch(2, 1.5)]);
    s.link(reverse ? s.b : s.a, reverse ? s.a : s.b, options);
    result(s.w.time.advance(1));
    result(s.w.time.advance(360000));
    result(local.stop());
    if (reinstall) {
      const replacement = result(cohesion(s.w, s.a, options));
      check(!local.stop().accepted, "stale stop cannot remove the replacement");
      result(replacement.stop());
      const guard = result(
        s.w.connect(
          [
            {
              role: "grain",
              accepts: (f: Flight) => f.get(f.member(0)!)?.x === 0,
            },
          ] as const,
          { grain: s.a[0] },
        ),
      );
      const refused = s.w.time.elapse(host(100));
      check(!refused.accepted, "vetoed policy change");
      result(s.w.withdraw(guard));
      result(s.w.time.elapse(host(0)));
    } else result(s.w.time.advance(1));
    particle(s.read(s.a), 0, 0.01, 0, 0.1, 0);
    particle(s.read(s.a), 1, 0.74, 0, -0.1, 0);
    particle(s.read(s.b), 2, 1.5, 0, 0, 0);
    result(s.w.dispose());
  }

for (const reverse of [false, true]) {
  const s = setup(100);
  const options = {
    pull: { unit: "N/m", value: 2 },
    damping: { unit: "N s/m", value: 2 },
  } as const;
  const local = result(cohesion(s.w, s.a, options));
  s.emit(
    s.a,
    [0, 1, 2].flatMap((i) => [
      launch(2 * i, 0, 6 * i),
      launch(2 * i + 1, 0.75, 6 * i),
    ]),
  );
  s.emit(
    s.b,
    [0, 1, 2].map((i) => launch(i, 1.5, 6 * i)),
  );
  s.link(reverse ? s.b : s.a, reverse ? s.a : s.b, options);
  result(s.w.time.advance(1));
  const id = s.read(s.a).member(1)!;
  result(
    s.w.edit((d) =>
      d.submit(
        s.a[2],
        "drive",
        { id, value: acceleration(4, 0) },
        captureGrainAcceleration,
      ),
    ),
  );
  result(s.w.time.advance(2));
  result(local.stop());
  result(s.w.time.advance(1));
  particle(s.read(s.a), 2, 0.01, 6, 0.1, 0);
  particle(s.read(s.a), 3, 0.74, 6, -0.1, 0);
  particle(s.read(s.b), 1, 1.5, 6, 0, 0);
  result(s.w.dispose());
}

for (const reversed of [false, true])
  for (const reverse of [false, true]) {
    const s = setup(125, false, reversed);
    const contact = result(
      discs(s.w, s.a, { radius: { unit: "m", value: 1 }, restitution: 0 }),
    );
    s.emit(s.a, [launch(0, -1), launch(1, 1)]);
    s.emit(s.b, [launch(2, 0)]);
    s.link(reverse ? s.b : s.a, reverse ? s.a : s.b, {
      spacing: { unit: "m", value: 0.5 },
      reach: { unit: "m", value: 1.25 },
      damping: { unit: "N s/m", value: 1 },
    });
    result(s.w.time.advance(1));
    result(s.w.time.advance(360000));
    result(contact.stop());
    const guard = result(
      s.w.connect(
        [
          {
            role: "grain",
            accepts: (f: Flight) => f.get(f.member(0)!)?.x === -1,
          },
        ] as const,
        { grain: s.a[0] },
      ),
    );
    const refused = s.w.time.elapse(host(125));
    check(!refused.accepted, "contact release can be vetoed");
    result(s.w.withdraw(guard));
    const retry = s.w.time.elapse(host(0));
    result(retry);
    check(
      paid(retry).length === 2,
      "released contact exposes both linked springs",
    );
    particle(s.read(s.a), 0, -0.96875, 0, 0.25, 0);
    particle(s.read(s.a), 1, 0.96875, 0, -0.25, 0);
    result(s.w.dispose());
  }
