import {
  accepted,
  bonded,
  connectedRegions,
  current,
  damageHistory,
  dividePlate,
  plateFrame,
  Region,
  regionId,
  type DamageHistory,
  type Evolution,
  type FractureBalance,
} from "@promptctl/candymotion";
import {
  attachSpring,
  onCarrier,
  separating,
  type Actuation,
  type AssemblyFrame,
  type Body,
  type BodyId,
  type ElasticStep,
} from "@promptctl/candymotion/rapier";
import { R, setup, expect, force, impulse, copy } from "./rapier-load.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { at, sheet } from "./plate.js";
import { plane } from "./fracture-work.js";
import { result } from "./result.js";

function check(ok: unknown, why: string): asserts ok {
  if (!ok) throw Error(why);
}
const square = (r: number) => [at(-r, -r), at(r, -r), at(r, r), at(-r, r)];
const solid = new Region(sheet, [square(0.5)]);
const ring = new Region(sheet, [square(0.5), square(0.25)]);
function stop(x: number): Body {
  return {
    id: Symbol(),
    x,
    y: 0,
    motion: { kind: "fixed" },
    shape: { kind: "box", halfWidth: 0.125, halfHeight: 1 },
  };
}

function trial(
  perforated: boolean,
  tough = false,
  veto = false,
  offset = 0.375,
) {
  const region = perforated ? ring : solid;
  const cut = dividePlate(region, at(0, -0.5), at(0, 0.5));
  const [a, b] = cut.parts.map((p) => p.id);
  const count = perforated ? 2 : 1;
  const graph = bonded(
    [a, b],
    Array.from({ length: count }, () => ({ a, b, key: Symbol() })),
  );
  const body: Body = {
    id: Symbol(),
    x: 0,
    y: 0,
    shape: { kind: "plate", region, metresPerUnit: 1 },
    motion: { kind: "dynamic", density: perforated ? 4 / 3 : 1 },
  };
  const left = stop(-2.375),
    wall = stop(2.5);
  const cost = nativeCost();
  const { w, state, port, id, read, pose } = setup(
    [body, left, wall],
    125,
    { ...R, ...counted(R, () => cost) },
    1,
  );
  const pin = plateFrame(region, 1);
  const local = (y = 0) => pin.on(id, at(-0.375, y));
  const stock = result(w.install({ id: Symbol(), initial: graph }, (v) => v));
  const material = () => result(w.read(stock));
  const bonds = graph.bonds.map(({ id: bond }, i) => {
    const link = result(
      attachSpring(w, state, port, {
        source: "bridge " + i,
        a: { frame: { local: read().member(left.id)! }, x: 0, y: 0 },
        b: local(),
        material: {
          restLength: { unit: "m", value: 2 },
          stiffness: { unit: "N/m", value: 16 / count },
          damping: { unit: "N s/m", value: 0.8 / count },
        },
        fracture: {
          bond,
          plane: plane(
            1 / count,
            1,
            2.4,
            perforated && !i ? 0.2 : tough ? 1 : 0.5,
          ),
        },
      }),
    );
    const start = damageHistory(bond);
    const record = result(
      w.install<FractureBalance | undefined>(
        { id: Symbol(), initial: undefined },
        (v) => v,
      ),
    );
    const balance = () => result(w.read(record));
    const last = () => result(w.read(link.history)).last!;
    // Observe solved work as a consequence of this same interval. An
    // already measured deposit remains historical after the path retires.
    result(
      w.edit(
        (d) =>
          [
            d.transform(
              {
                initial: start,
                capture: (v: DamageHistory) => v,
                evolve(
                  prior: DamageHistory,
                  step: ElasticStep<symbol> | undefined,
                  interval,
                ) {
                  const paid =
                    step?.interval.end.value === interval.end.value
                      ? step.deposit?.propose(prior)
                      : undefined;
                  return {
                    next: paid?.history ?? prior,
                    output: paid,
                    needs: [],
                  };
                },
              },
              [0],
              [current(link.history, (h) => h.last, Object.is)],
              (step) => step,
              (paid: FractureBalance | undefined, edit, self) => {
                if (!paid) return undefined;
                edit.set(record, paid);
                if (paid.history.opened) {
                  edit.withdraw(self);
                  link.withdraw(edit);
                }
                return undefined;
              },
              (v) => v,
            ),
          ] as const,
      ),
    );
    return { link, last, bond, balance, start };
  });
  const path = bonds[count - 1]!;
  const apply = (amount: number) =>
    result(
      w.edit((d) =>
        d.submit(port, "hammer", impulse(id, local(), amount), copy),
      ),
    );
  const step = () => result(w.time.advance(1));
  apply(2);
  step();
  expect(pose().x, 0.25);
  check(!path.balance(), "impulse alone");
  step();
  const first = path.balance()!;
  const measured = path.last();
  expect(measured.start.tension.value, 8 / count);
  expect(measured.work.value, 1 / count);
  expect(
    measured.end.energy.value - measured.start.energy.value,
    0.625 / count,
  );
  expect(measured.dissipation.value, 0.4 / count);
  expect(measured.residual.value, -0.325 / count);
  expect(measured.deposit!.amount.value, 0.3 / count);
  expect(first.history.damage, 0.3 / count);
  check(
    !first.history.opened && !measured.deposit!.propose(first.history),
    "duplicate or premature fracture",
  );
  if (perforated) {
    const other = bonds[0]!;
    check(
      other.balance()!.history.opened && !other.link.read().accepted,
      "missed narrow bridge",
    );
    result(w.set(stock, graph.without(other.bond)));
  }
  check(
    connectedRegions(material()).length === 1 && read().get(id),
    "lost survivor",
  );

  // On the solid sample the next 9.2 N reaction reverses a +1 m/s start.
  // Signed travel is negative even though the start velocity was positive.
  if (!perforated) {
    step();
    expect(pose().vx, -0.15);
    expect(pose().x - 0.375, -0.01875);
    check(
      !path.last().deposit && path.balance() === first,
      "unloading paid again",
    );
  }
  // Unload to the original rest position and stop. A testing frame
  // counters the measured path force while the hammer returns the plate.
  function drive(v: number) {
    const support = result(path.link.read()).state.a.force.x.value;
    result(
      w.edit((d) => {
        d.submit(port, "crosshead", force(id, local(), support), copy);
        d.submit(port, "return", impulse(id, local(), v - pose().vx), copy);
      }),
    );
    step();
  }
  drive(-pose().x * 8);
  drive(0);
  expect(pose().x, 0);
  expect(pose().vx, 0);
  check(path.balance() === first, "lost unloaded history");
  apply(2);
  step();
  const before = read();
  if (veto) {
    const gate = result(
      w.connect(
        [{ role: "unchanged", accepts: (f: typeof before) => f === before }],
        { unchanged: state },
      ),
    );
    const attempt = w.time.advance(1);
    check(
      !attempt.accepted &&
        !attempt.transfers.length &&
        path.balance() === first &&
        path.link.read().accepted &&
        read() === before,
      "leaked payment",
    );
    result(w.withdraw(gate));
  }
  step();
  const paid = path.balance()!;
  expect(paid.history.damage, perforated ? 0.375 : 0.6);
  expect(paid.spent.value, tough ? 0.6 : 0.5 / count);
  expect(paid.surplus.value, tough ? 0 : perforated ? 0.125 : 0.1);
  if (tough) {
    check(
      !paid.history.opened && read().get(id) && path.link.read().accepted,
      "ignored toughness",
    );
    result(w.dispose());
    return [];
  }
  check(
    paid.history.opened && !path.link.read().accepted,
    "still transmitting",
  );
  expect(paid.released.value, (8 * pose().x ** 2) / count);

  const prior = pose();
  const after = material().without(path.bond);
  check(connectedRegions(after).length === 2, "unbroken");
  // The release tool applies a separate off-centre force to the paid
  // carrier. Only the accepted strike may publish the final separation.
  function release(y: number) {
    const split = onCarrier(id, cut);
    return { split, command: separating(force(id, local(y), 1), split) };
  }
  const original = release(veto ? -offset : offset);
  const target = result(
    w.install({ id: Symbol(), initial: original }, (v) => v),
  );
  const [issued] = result(
    w.edit((d) => {
      const supply = d.contribute(
        port,
        { source: "release", decide: () => "once" },
        (v: Actuation) => v,
        [0],
        [accepted(target, (v) => v.command, Object.is)],
        (v) => v,
        copy,
      );
      const rule: Evolution<undefined, boolean, boolean, never> = {
        initial: undefined,
        evolve(next, ok) {
          if (!ok) throw Error("unconfirmed release");
          return { next, output: ok, needs: [] };
        },
      };
      const account = d.transform(
        rule,
        [0, 1],
        [
          current(state, (f) => f, Object.is),
          accepted(target, (v) => v.command, Object.is),
        ],
        (f, command) => f.applied(command),
        (_, edit, self) => {
          edit.set(stock, after);
          edit.withdraw(self);
          edit.withdraw(issued);
          return undefined;
        },
      );
      return [supply, account] as const;
    }),
  );
  let attemptId: BodyId | undefined;
  if (veto) {
    const gate = result(
      w.connect(
        [
          {
            role: "hold",
            accepts: (f: AssemblyFrame) => {
              attemptId = f.successor(original.split, original.split.key(a));
              return !attemptId;
            },
          },
        ],
        { hold: state },
      ),
    );
    const steps = cost.steps;
    const refused = w.time.advance(1);
    check(
      !refused.accepted &&
        attemptId &&
        cost.steps === steps + 1 &&
        !refused.transfers.length &&
        material().bonds.length === 1 &&
        pose() === prior &&
        path.balance() === paid,
      "leaked final cut",
    );
    result(w.withdraw(gate));
    result(w.set(target, release(offset)));
  }
  step();
  const { split } = result(w.read(target));
  check(!read().get(id) && !material().bonds.length, "carrier still live");
  const children = cut.parts.map(
    ({ id: part }) => read().successor(split, split.key(part))!,
  );
  if (veto)
    check(
      !read().successor(original.split, original.split.key(a)) &&
        !read().canReceive(attemptId!),
      "proposal acquired authority",
    );
  const pieces = children.map((child) => read().get(child)!);
  const centre = prior.x + (prior.vx + 0.125) * 0.125;
  const inertia = (perforated ? 1.25 : 1) / 6;
  const spin = (-offset * 0.125) / inertia;
  let mass = 0,
    cx = 0,
    cy = 0,
    px = 0,
    py = 0,
    angular = 0;
  for (const piece of pieces) {
    const { x, y, vx, vy, mass: properties } = piece;
    const m = properties!.mass;
    mass += m;
    cx += m * x;
    cy += m * y;
    px += m * vx;
    py += m * vy;
    angular +=
      properties!.inertia * piece.spin + m * ((x - centre) * vy - y * vx);
    expect(m, 0.5);
    expect(piece.spin, spin);
    expect(vx, prior.vx + 0.125 - spin * y);
    expect(vy, spin * (x - centre));
    const r = perforated ? 7 / 24 : 0.25;
    expect(Math.hypot(x - centre, y), r);
  }
  expect(mass, 1);
  expect(cx, centre);
  expect(cy, 0);
  expect(px, prior.vx + 0.125);
  expect(py, 0);
  expect(angular, -offset * 0.125);
  for (const x of [-0.375, 0.375]) {
    const mark = at(x, 0.125);
    const owner = split.owner(mark)!;
    const position = read().get(read().successor(split, split.key(owner))!)!;
    const child = cut.parts.find((p) => p.id === owner)!;
    const placed = plateFrame(child.region, 1).world(mark, position);
    expect(
      placed.x,
      centre + x * Math.cos(position.angle) - 0.125 * Math.sin(position.angle),
    );
    expect(
      placed.y,
      x * Math.sin(position.angle) + 0.125 * Math.cos(position.angle),
    );
  }
  let contact = false;
  for (let n = 0; n < 24 && !contact; n++) {
    step();
    const stop = read().member(wall.id)!;
    contact = read().contacts.some(
      (c) =>
        c.kind === "solved" &&
        ((c.from === stop && children.includes(c.to)) ||
          (c.to === stop && children.includes(c.from))),
    );
  }
  check(contact, "no later contact");
  const outcome = children.flatMap((child) => {
    const p = read().get(child)!;
    return [p.x, p.y, p.vx, p.vy, p.angle, p.spin];
  });
  result(w.dispose());
  return [spin, ...outcome];
}
for (const perforated of [false, true]) {
  const clean = trial(perforated);
  const retry = trial(perforated, false, true);
  check(
    clean.every((v, i) => v === retry[i]),
    "changed branch after veto",
  );
  check(
    trial(perforated, false, false, -0.375)[0] !== clean[0],
    "missed changed impact",
  );
}
trial(false, true);

// Identical impulse, different relative speed before delivery.
function moving(vx: number, threshold: number) {
  const wall = stop(0);
  const { w, state, port, id, read } = setup(
    [
      {
        id: Symbol(),
        x: 1.25,
        y: 0,
        shape: { kind: "plate", region: solid, metresPerUnit: 1 },
        motion: { kind: "dynamic", density: 1, vx },
      },
      wall,
    ],
    125,
    R,
    1,
  );
  const a = regionId(),
    b = regionId();
  const bond = bonded([a, b], [{ a, b, key: Symbol() }]).bonds[0]!.id;
  const centre = (local: BodyId) => ({ frame: { local }, x: 0, y: 0 });
  const link = result(
    attachSpring(w, state, port, {
      source: "loaded",
      a: centre(read().member(wall.id)!),
      b: centre(id),
      material: {
        restLength: { unit: "m", value: 1 },
        stiffness: { unit: "N/m", value: 16 },
        damping: { unit: "N s/m", value: 0 },
      },
      fracture: { bond, plane: plane(1, 1, threshold, 0.5) },
    }),
  );
  result(
    w.edit((d) => d.submit(port, "tap", impulse(id, centre(id), 1), copy)),
  );
  result(w.time.advance(1));
  const work = result(w.read(link.history)).last!.deposit?.amount.value;
  result(w.dispose());
  return work;
}
expect(moving(0.5, 2.4)!, 0.21);
expect(moving(1.5, 2.4)!, 0.51);
check(moving(1.5, 4.5) === undefined, "below tensile strength");
