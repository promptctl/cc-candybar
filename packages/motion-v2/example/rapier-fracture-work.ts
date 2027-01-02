import {
  accepted,
  bonded,
  connectedRegions,
  dividePlate,
  plateFrame,
  Region,
  regionId,
  type FractureBalance,
} from "@promptctl/candymotion";
import {
  attachSpring,
  onCarrier,
  type AssemblyFrame,
  type ElasticLink,
  type Body,
  type BodyId,
  followFracture,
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

type Link = ElasticLink<symbol, symbol>;
class Forward {
  #path: Link;
  constructor(path: Link) {
    this.#path = path;
  }
  get history() {
    return this.#path.history;
  }
  withdraw(edit: Parameters<Link["withdraw"]>[0]) {
    return this.#path.withdraw(edit);
  }
}

function trial(
  perforated: boolean,
  tough = false,
  veto = false,
  offset = 0.375,
  reverse = false,
) {
  const region = perforated ? ring : solid;
  const cut = dividePlate(region, at(0, -0.5), at(0, 0.5));
  const [a, b] = cut.parts.map((p) => p.id);
  const weak = Symbol("weak"),
    strong = Symbol("strong");
  const keys = perforated ? [weak, strong] : [strong];
  const count = keys.length;
  const graph = bonded(
    [a, b],
    (reverse ? keys.reverse() : keys).map((key) => ({ a, b, key })),
  );
  const body: Body = {
    id: Symbol(),
    x: 0,
    y: 0,
    shape: { kind: "plate", region, metresPerUnit: 1 },
    motion: { kind: "dynamic", density: perforated ? 4 / 3 : 1 },
  };
  const left = stop(-2),
    wall = stop(2.5);
  const cost = nativeCost();
  const { w, state, port, id, read, pose } = setup(
    [body, left, wall],
    125,
    { ...R, ...counted(R, () => cost) },
    1,
  );
  const split = onCarrier(id, cut);
  const pin = plateFrame(region, 1);
  const local = (y = 0) => pin.on(id, at(-0.375, y));
  const stock = result(w.install({ id: Symbol(), initial: graph }, (v) => v));
  const material = () => result(w.read(stock));
  const bonds = graph.bonds.map(({ id: bond, key }) => {
    const link = result(
      attachSpring(w, state, port, {
        source: key === weak ? "weak" : "strong",
        a: { frame: { local: read().member(left.id)! }, x: 0, y: 0 },
        b: { frame: { local: id }, x: 0, y: 0 },
        material: {
          restLength: { unit: "m", value: 2 },
          stiffness: { unit: "N/m", value: 16 / count },
          damping: { unit: "N s/m", value: 0.8 / count },
        },
        fracture: {
          bond,
          separate: key === strong ? split : undefined,
          plane: plane(1 / count, 1, 2.4, key === weak ? 0.2 : tough ? 1 : 0.5),
        },
      }),
    );

    const record = result(
      w.install<FractureBalance | undefined>(
        { id: Symbol(), initial: undefined },
        (v) => v,
      ),
    );
    const balance = () => result(w.read(record));
    const last = () => result(w.read(link.history)).last!;
    result(
      w.edit(
        (d) =>
          [
            followFracture(d, new Forward(link), (paid, edit) => {
              edit.set(record, paid);
              if (paid.history.opened) {
                const rest =
                  key === weak
                    ? graph.without(bond)
                    : graph.without(
                        bond,
                        ...graph.bonds
                          .filter((b) => b.id !== bond)
                          .map((b) => b.id),
                      );
                edit.set(stock, rest);
              }
              return undefined;
            }),
          ] as const,
      ),
    );
    return { link, last, key, bond, balance };
  });
  const path = bonds.find((p) => p.key === strong)!;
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
    first.interval.end.value === 2 &&
      measured.deposit!.interval === measured.interval,
    "undated measurement",
  );
  check(
    !first.history.opened && !measured.deposit!.propose(first.history),
    "duplicate or premature fracture",
  );
  if (perforated) {
    const other = bonds.find((p) => p.key === weak)!;
    check(
      other.balance()!.history.opened && !other.link.read().accepted,
      "missed narrow bridge",
    );
    check(!material().bonds.some((b) => b.id === other.bond), "unpaid bridge");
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
  const prior = pose();
  // A balanced couple on the final stroke changes spin with no net shove.
  const target = result(
    w.install({ id: Symbol(), initial: veto ? -offset : offset }),
  );
  const [issued] = result(
    w.edit((d) => {
      d.submit(port, "counterforce", force(id, local(), -1), copy);
      return [
        d.contribute(
          port,
          { source: "strike", decide: () => "once" },
          (y: number) => force(id, local(y), 1),
          [0],
          [accepted(target)],
          (y) => y,
          copy,
        ),
      ] as const;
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
              attemptId = f.successor(split, split.key(a));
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
        path.balance() === first &&
        path.link.read().accepted &&
        !read().canReceive(attemptId),
      "leaked final payment or cut",
    );
    const stale = attemptId;
    check(
      !w.edit((d) =>
        d.submit(
          port,
          "rejected child",
          impulse(stale, { frame: { local: stale }, x: 0, y: 0 }),
          copy,
        ),
      ).accepted,
      "rejected child accepted a load",
    );
    result(w.withdraw(gate));
    result(w.set(target, offset));
  }
  step();
  const paid = path.balance()!;
  expect(paid.history.damage, perforated ? 0.375 : 0.6);
  expect(paid.spent.value, tough ? 0.6 : 0.5 / count);
  expect(paid.surplus.value, tough ? 0 : perforated ? 0.125 : 0.1);
  result(w.withdraw(issued));
  if (tough) {
    check(
      !paid.history.opened &&
        read().get(id) &&
        path.link.read().accepted &&
        material().bonds.length === 1,
      "ignored toughness",
    );
    result(w.dispose());
    return [];
  }
  check(
    paid.history.opened &&
      !path.link.read().accepted &&
      !read().get(id) &&
      connectedRegions(material()).length === 2 &&
      paid.interval.end.value === w.time.tick.value,
    "non-atomic opening",
  );
  const children = cut.parts.map(
    ({ id: part }) => read().successor(split, split.key(part))!,
  );
  if (veto)
    check(
      !children.includes(attemptId!) && !read().canReceive(attemptId!),
      "proposal acquired authority",
    );
  const pieces = children.map((child) => read().get(child)!);
  const speed = prior.vx - (8 / count) * 0.125;
  const centre = prior.x + speed * 0.125;
  expect(paid.released.value, (8 * centre ** 2) / count);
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
    expect(vx, speed - spin * y);
    expect(vy, spin * (x - centre));
    const r = perforated ? 7 / 24 : 0.25;
    expect(Math.hypot(x - centre, y), r);
  }
  expect(mass, 1);
  expect(cx, centre);
  expect(cy, 0);
  expect(px, speed);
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
  return [
    spin,
    paid.interval.end.value,
    paid.spent.value,
    paid.surplus.value,
    ...outcome,
  ];
}
for (const perforated of [false, true]) {
  const clean = trial(perforated);
  const retry = trial(perforated, false, true);
  if (perforated) {
    const reversed = trial(true, false, false, 0.375, true);
    check(
      clean.every((v, i) => v === reversed[i]),
      "storage chose a bridge",
    );
  }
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
