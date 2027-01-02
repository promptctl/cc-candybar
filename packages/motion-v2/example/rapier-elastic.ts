import {
  accepted,
  bonded,
  connectedRegions,
  plateFrame,
  Region,
  regionId,
} from "@promptctl/candymotion";
import {
  assembly,
  attachSpring,
  captureLoad,
  type Body,
  type BodyId,
  type ElasticLink,
} from "@promptctl/candymotion/rapier";
import { at, sheet } from "./plate.js";
import { result } from "./result.js";
import { R, setup, force, expect } from "./rapier-load.js";
import { counted, nativeCost } from "./rapier-counters.js";
import { spring } from "./axial.js";

const panel = new Region(sheet, [
  [at(-0.25, -0.5), at(0.25, -0.5), at(0.25, 0.5), at(-0.25, 0.5)],
]);
const local = plateFrame(panel, 1);
const pin = (id: BodyId, y = 0) => local.on(id, at(0, y));
function cell(x: number, y: number, fixed = false, spin = 0): Body {
  return {
    id: Symbol(),
    x,
    y,
    shape: { kind: "plate", region: panel, metresPerUnit: 1 },
    motion: fixed ? { kind: "fixed" } : { kind: "dynamic", density: 2, spin },
  };
}
function check(value: unknown, why: string): asserts value {
  if (!value) throw Error(why);
}
type Link = ElasticLink<symbol, symbol>;
function strip(held: boolean, reverse: boolean) {
  const wall = cell(0, 0, true),
    bar = cell(held ? 1.1 : 1, 0, held),
    quiet = cell(0, 10);
  const support = cell(1, 10, true);
  const list = [wall, bar, quiet, support];
  const { w, state, port, read } = setup(reverse ? list.reverse() : list, 5);
  const fixed = read().member(wall.id)!,
    moving = read().member(bar.id)!;
  const a = regionId(),
    b = regionId();
  const paths = bonded(
    [a, b],
    [
      { key: Symbol("first"), a, b },
      { key: Symbol("second"), a, b },
    ],
  );
  const stock = result(w.install({ id: Symbol(), initial: paths }, (v) => v));
  function install(source: string) {
    return result(
      attachSpring(w, state, port, {
        source,
        a: pin(fixed),
        b: pin(moving),
        material: { ...spring(100), damping: { unit: "N s/m", value: 16 } },
      }),
    );
  }
  const resting = result(
    attachSpring(w, state, port, {
      a: pin(read().member(quiet.id)!),
      b: pin(read().member(support.id)!),
      source: "isolated",
      material: spring(100),
    }),
  );
  const [first, second] = [install("first"), install("second")];
  const sample = (link: Link) => result(link.read()).state;
  const open = (link: Link, i: number) => {
    const next = result(w.read(stock)).without(paths.bonds[i]!.id);
    result(
      w.edit((d) => {
        d.set(stock, next);
        link.withdraw(d);
      }),
    );
    check(
      !link.read().accepted && !w.read(link.history).accepted,
      "retired path",
    );
    return connectedRegions(result(w.read(stock))).length;
  };
  if (!held) {
    result(
      w.edit((d) => {
        const control = d.install({ id: Symbol(), initial: 20 });
        return [
          d.contribute(
            port,
            { source: "draw", decide: () => "repeat" },
            (n: number) => force(moving, pin(moving), n),
            [0],
            [accepted(control)],
            (v) => v,
            captureLoad,
          ),
        ] as const;
      }),
    );
    result(w.time.advance(400));
  }
  const asleep = result(resting.read());
  const prior = sample(second);
  expect(prior.load.extension.value, 0.1);
  expect(prior.a.force.x.value + sample(first).a.force.x.value, 20);
  check(prior.a.mark?.x === 0 && prior.b.mark?.y === 0, "lost marks");
  check(open(first, 0) === 1, "lost parallel path");
  expect(sample(second).tension.value, 10);
  if (!held) {
    result(w.time.advance(400));
    expect(sample(second).load.extension.value, 0.2);
    expect(sample(second).tension.value, 20);
    check(
      read().get(read().member(quiet.id)!)!.sleeping &&
        result(resting.read()) === asleep,
      "woke unrelated stock",
    );
    const kick = force(moving, pin(moving), 1);
    result(w.edit((d) => d.submit(port, "tap", kick, captureLoad)));
    result(w.time.advance(1));
  }
  const before = read().get(moving)!;
  if (!held) check(before.vx > 0, "missing motion");
  check(
    open(second, 1) === 2 && read().get(moving) === before,
    "release discontinuity",
  );
  result(w.dispose());
}
for (const held of [true, false])
  for (const reverse of [true, false]) strip(held, reverse);

// Two horizontal threads hook a moving panel to a support. A third
// pulls vertically. The input has the same total force in every trial.
function membrane(height: number, spin: number, veto = false) {
  const cost = nativeCost();
  const wall = cell(0, 0, true),
    panel = cell(1.125, 0, false, spin),
    top = cell(1.125, 1.5, true);
  const { w, state, port, read } = setup([panel, top, wall], 5, {
    ...R,
    ...counted(R, () => cost),
  });
  const left = read().member(wall.id)!,
    right = read().member(panel.id)!;
  const upper = read().member(top.id)!;
  const thread = (id: BodyId, y: number, rest: number, source: string) =>
    result(
      attachSpring(w, state, port, {
        a: pin(id, y),
        b: pin(right, y),
        source,
        material: spring(100, rest),
      }),
    );
  const high = thread(left, 0.25, 1.025, "upper");
  const low = thread(left, -0.25, 1.025, "lower");
  const cross = thread(upper, 0, 1.45, "vertical");
  const sample = (link: Link) => result(link.read());
  const before = sample(high);
  check(
    Object.isFrozen(before.state.b.anchor.frame) &&
      Object.isFrozen(before.state.b.force.at.frame) &&
      before.state.b.anchor === before.state.b.force.at,
    "the force must retain the measured anchor",
  );
  const held = read();
  check(
    !w.set(state, { kind: "remove", id: right }).accepted && read() === held,
    "lost required anchor",
  );
  const source = force(right, pin(right, height), 20);
  result(w.edit((d) => d.submit(port, "pull", source, captureLoad)));
  if (veto) {
    const deny = result(
      w.connect(
        [
          {
            role: "initial",
            accepts: (f: typeof held) => f.get(right)!.vy === 0,
          },
        ],
        { initial: state },
      ),
    );
    const attempted = w.time.advance(1);
    check(
      !attempted.accepted &&
        !attempted.transfers.length &&
        w.time.tick.value === 0 &&
        sample(high) === before &&
        read() === held &&
        cost.steps === 1,
      "leaked provisional response",
    );
    result(w.withdraw(deny));
  }
  const solve = w.time.advance(1);
  result(solve);
  check(
    solve.transfers.length === 4 && cost.steps === (veto ? 2 : 1),
    "extra reactions",
  );
  const body = read().get(right)!;
  for (const [link, y] of [
    [high, 0.25],
    [low, -0.25],
  ] as const) {
    const { state: now, last } = sample(link);
    check(
      last &&
        last.interval.end.value === 1 &&
        now.b.pose === body &&
        now.b.mark?.y === y,
      "out of step",
    );
    const pull = 10 - 4 * spin * y;
    expect(last.start.a.force.x.value, pull);
    expect(last.start.b.force.x.value, -pull);
    expect(last.work.value, pull * (body.x - 1.125 - y * Math.sin(body.angle)));
    expect(last.dissipation.value, 4 * (spin * y) ** 2 * 0.005);
    expect(
      last.work.value,
      now.energy.value -
        last.start.energy.value +
        last.dissipation.value +
        last.residual.value,
    );
    const strain =
      Math.hypot(
        body.x - y * Math.sin(body.angle),
        body.y + y * Math.cos(body.angle) - y,
      ) /
        1.025 -
      1;
    expect(now.strain, strain);
    // A drawing can move the displayed endpoint independently.
    const screenY = now.b.at.y + 0.75;
    check(
      screenY !== sample(link).state.b.at.y && sample(link).state === now,
      "paint changed the solve",
    );
  }
  expect(sample(cross).last!.start.a.force.y.value, -5);
  expect(body.mass!.mass * body.vy, 5 * 0.005);
  expect(
    body.mass!.inertia * (body.spin - spin),
    (-0.5 * spin - 20 * height) * 0.005,
  );
  const saved = [
    body.x,
    body.y,
    body.vx,
    body.vy,
    body.angle,
    body.spin,
    sample(high).state.strain,
    sample(low).state.strain,
  ];
  result(w.dispose());
  return saved;
}
const centred = membrane(0, 2);
const retried = membrane(0, 2, true);
check(
  centred.every((n, i) => n === retried[i]),
  "retry changed result",
);
const offCentre = membrane(0.25, 2);
check(
  centred[5] !== offCentre[5] && centred[6] !== offCentre[6],
  "no localized flex",
);
membrane(0, -2);

// Same coordinates. The scale and the authority to receive are independent.
{
  const wall = cell(0, 0, true),
    bar = cell(1, 0);
  const { w, state, port, read } = setup([wall, bar]);
  const [, foreign] = result(
    w.edit((d) => assembly(d, R, { gravity: { x: 0, y: 0 }, bodies: [bar] })),
  );
  const a = read().member(wall.id)!,
    b = read().member(bar.id)!;
  const path = { source: "pair", a: pin(a), b: pin(b), material: spring(100) };
  const baseline = result(w.inspect()).members.length;
  const scaled = (id: BodyId) => plateFrame(panel, 2).on(id, at(0, 0));
  check(!attachSpring(w, state, foreign, path).accepted, "foreign port");
  check(
    !attachSpring(w, state, port, { ...path, a: scaled(a) }).accepted,
    "foreign fixed mark",
  );
  check(
    !attachSpring(w, state, port, { ...path, b: scaled(b) }).accepted,
    "foreign dynamic mark",
  );
  const link = result(attachSpring(w, state, port, path));
  result(w.edit((d) => link.withdraw(d)));
  result(w.set(state, { kind: "remove", id: b }));
  check(
    !attachSpring(w, state, port, path).accepted &&
      result(w.inspect()).members.length === baseline,
    "retained retired path",
  );
  result(w.dispose());
}

// Editing an offset support changes the current strain at the same tick.
// It cannot retroactively change the last accepted interval's work.
{
  const left = cell(0, 0, true),
    right = cell(1, 0, true);
  const { w, state, port, read } = setup([left, right]);
  const a = read().member(left.id)!,
    b = read().member(right.id)!;
  const link = result(
    attachSpring(w, state, port, {
      source: "offset",
      a: pin(a, 0.25),
      b: pin(b, 0.25),
      material: spring(24, 0.75),
    }),
  );
  void function authority() {
    // @ts-expect-error Observation carries no authority to retire a guard.
    w.withdraw(link.read);
    // @ts-expect-error History cannot be retired without the forces.
    w.withdraw(link.history);
  };
  const current = () => result(link.read());
  expect(current().state.tension.value, 6);
  result(w.time.advance(1));
  const before = current();
  check(
    before.last && before.last.end === before.state,
    "missing measured end",
  );
  result(w.set(state, { kind: "rotate", id: a, angle: Math.PI / 2 }));
  const turned = current();
  check(
    result(w.read(link.history)).last === before.last &&
      turned.last === before.last &&
      turned.state.a.pose === read().get(a) &&
      w.time.tick.value === 1,
    "pose edit changed work",
  );
  expect(turned.state.tension.value, 24 * (Math.hypot(1.25, 0.25) - 0.75));
  result(w.dispose());
}
