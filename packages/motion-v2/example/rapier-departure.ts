import {
  accepted,
  footprintCoverage,
  plateFrame,
  polyline,
  Region,
} from "@promptctl/candymotion";
import {
  Departure,
  releaseWhenClear,
  type Body,
  type DepartureReceipt,
} from "@promptctl/candymotion/rapier";
import { R, setup, expect } from "./rapier-load.js";
import { at, sheet } from "./plate.js";
import { result } from "./result.js";
import {
  apertureFrame,
  rectangle,
  permitsPassage,
} from "./glasswing-shutters.js";
import { nativeCost, counted } from "./rapier-counters.js";

function check(ok: unknown, why: string): asserts ok {
  if (!ok) throw Error(why);
}
const panel = new Region(sheet, [
  [at(-0.25, -0.25), at(0.25, -0.25), at(0.25, 0.25), at(-0.25, 0.25)],
]);
const pin = plateFrame(panel, 1);
const impulse = {
  x: { unit: "N s", value: 2 },
  y: { unit: "N s", value: 0 },
} as const;

function fixture(y: number, fixed: boolean, moving = false) {
  const support: Body = {
    id: Symbol("support"),
    x: -1,
    y,
    shape: { kind: "box", halfWidth: 0.25, halfHeight: 0.125 },
    motion: fixed
      ? { kind: "fixed" }
      : {
          kind: "dynamic",
          density: 16,
          vx: moving ? 1.5 : 0,
          vy: moving ? -2 : 0,
          spin: moving ? 2 : 0,
        },
  };
  const part: Body = {
    id: Symbol("part"),
    x: 0,
    y: y + 0.5,
    shape: { kind: "plate", region: panel, metresPerUnit: 1 },
    motion: {
      kind: "dynamic",
      density: 4,
      vx: moving ? 0.5 : 0,
      spin: moving ? 2 : 0,
    },
  };
  return { support, part, key: Symbol("fastener") };
}

function run(fixed: boolean, zero: boolean, veto = false, reverse = false) {
  const main = fixture(0, fixed, zero),
    peer = fixture(10, true);
  const cost = nativeCost();
  const bodies = [main.support, main.part, peer.support, peer.part];
  const { w, state, port, read } = setup(
    reverse ? bodies.reverse() : bodies,
    10,
    { ...R, ...counted(R, () => cost) },
  );
  const plan = Symbol("exit");
  const geom = apertureFrame(plan, { reverse });
  const route = polyline(plan, [
    { id: Symbol(), at: geom.at(0, 0.5) },
    { id: Symbol(), at: geom.at(2, 0.5) },
  ]);
  const length = route.length;
  const a = route.sample({ unit: "m", value: 0 }).at,
    b = route.sample(length).at;
  // A half-metre square sweeps the straight, horizontal exit.
  const corridor = geom.shape(
    rectangle(a.x - 0.25, a.y - 0.25, b.x + 0.25, b.y + 0.25),
  );
  const barriers = [
    geom.shutter(Symbol(), rectangle(0.6, 0.26, 0.7, 0.34)),
    geom.shutter(Symbol(), rectangle(1.4, 0.66, 1.5, 0.74)),
  ];
  const coverage = (n: number) =>
    footprintCoverage(corridor, barriers.slice(0, n));
  function install(group: typeof main, blocked: number, noKick: boolean) {
    const { key } = group;
    const part = read().member(group.part.id)!,
      support = read().member(group.support.id)!;
    result(
      w.set(state, {
        kind: "fasten",
        key,
        contacts: false,
        angle: 0,
        a: { frame: { local: support }, x: 1, y: 0.25 },
        b: pin.on(part, at(0, -0.25)),
      }),
    );
    const link = read().connection(key)!;
    const ticket = new Departure(link, part, noKick ? undefined : impulse);
    const route = result(
      w.install({ id: Symbol(), initial: coverage(blocked) }, (v) => v),
    );
    const book = result(
      w.install<DepartureReceipt | undefined>(
        { id: Symbol(), initial: undefined },
        (v) => v,
      ),
    );
    const clear = accepted(route, (c) => permitsPassage(c, "hold"));
    const pending = result(
      releaseWhenClear(w, state, port, ticket, clear, (receipt, edit) =>
        edit.set(book, receipt),
      ),
    );
    return {
      ticket,
      link,
      part,
      support,
      route,
      pending,
      receipt: () => result(w.read(book)),
    };
  }
  const target = install(main, zero ? 0 : 2, zero);
  const { ticket, part, support, link, route: gate } = target;
  if (!zero) {
    const spare = install(peer, 1, true);
    result(w.time.advance(400));
    check(!w.time.wake && !target.receipt(), "parked departure scheduled work");
    result(w.set(spare.route, coverage(0)));
    result(w.time.advance(1));
    check(
      spare.receipt()?.ticket === spare.ticket &&
        !target.receipt() &&
        read().connection(main.key) === link,
      "independent clearance",
    );
    result(w.time.advance(400));
    const before = cost.steps;
    result(w.set(gate, coverage(1)));
    const watch = w.time.wake;
    const quiet = w.time.advance(100);
    result(quiet);
    check(
      !watch &&
        !quiet.transfers.length &&
        cost.steps === before &&
        read().connection(main.key) === link &&
        !target.receipt(),
      "first shutter woke departure",
    );
    result(w.set(gate, coverage(0)));
  }
  const held = read(),
    before = cost.steps;
  if (veto) {
    const hold = result(
      w.connect(
        [
          {
            role: "hold",
            accepts: (f: typeof held) => !!f.connection(main.key),
          },
        ],
        { hold: state },
      ),
    );
    const refused = w.time.advance(1);
    check(
      !refused.accepted &&
        !refused.transfers.length &&
        cost.steps === before + 1 &&
        read() === held &&
        read().connection(main.key) === link &&
        target.pending.ticket === ticket &&
        !target.receipt(),
      "veto lost request or motion",
    );
    result(w.withdraw(hold));
  }
  const paid = w.time.advance(1);
  result(paid);
  const receipt = target.receipt();
  check(
    receipt &&
      receipt.ticket === ticket &&
      read().openings.get(ticket) === receipt &&
      !read().connection(main.key) &&
      Object.isFrozen(receipt.velocity) &&
      receipt.mark?.y === -0.25 &&
      receipt.interval.end.value === w.time.tick.value,
    "opening did not commit",
  );
  const mount = read().get(support)!,
    piece = read().get(part)!;
  expect(receipt.at.x, 0);
  expect(receipt.at.y, 0.25);
  expect(receipt.velocity.xPerSecond, zero ? 1 : 0);
  expect(receipt.velocity.yPerSecond, 0);
  expect(receipt.partImpulse.x.value, zero ? 0 : 2);
  expect(receipt.supportImpulse.x.value, zero ? 0 : -2);
  expect(receipt.supportImpulse.angular.value, zero ? 0 : 0.5);
  expect(receipt.partImpulse.angular.value, zero ? 0 : 0.5);
  check(receipt.reaction === (fixed ? "world" : "support"), "reaction owner");
  expect(piece.vx, zero ? 0.5 : 2);
  expect(mount.vx, fixed ? 0 : zero ? 1.5 : -1);
  expect(piece.spin * (1 / 24), zero ? 2 / 24 : 0.5);
  if (!fixed)
    expect(
      mount.spin * ((2 * (0.25 + 0.0625)) / 12),
      zero ? (4 * (0.25 + 0.0625)) / 12 : 0.5,
    );
  check(
    paid.transfers.filter((t) => t.source === "departure").length ===
      Number(!zero),
    "missing or repeated exchange",
  );
  check(
    !releaseWhenClear(
      w,
      state,
      port,
      ticket,
      accepted(gate, () => true),
    ).accepted,
    "second delivery",
  );
  const trace: number[] = [];
  for (let i = 0; i < 18; i++) {
    const next = w.time.advance(1);
    result(next);
    check(
      !read().openings.size &&
        !next.transfers.some((t) => t.source === "departure"),
      "replayed",
    );
    for (const id of [part, support]) {
      const body = read().get(id)!;
      trace.push(body.x, body.y, body.angle, body.vx, body.vy, body.spin);
    }
  }
  result(w.dispose());
  return trace;
}

for (const [fixed, zero] of [
  [false, false],
  [true, false],
  [false, true],
] as const) {
  const clean = run(fixed, zero),
    retry = run(fixed, zero, true),
    flipped = run(fixed, zero, false, true);
  check(
    clean.every((n, i) => n === retry[i] && n === flipped[i]),
    "different trajectories",
  );
}

// The support moves and turns while the ticket waits. Never sample
// launch velocity or the reaction arm at request time.
{
  const ready = fixture(0, false, true);
  const { w, state, read, port } = setup([ready.part, ready.support]);
  const part = read().member(ready.part.id)!,
    support = read().member(ready.support.id)!;
  const key = ready.key;
  result(
    w.set(state, {
      kind: "fasten",
      key,
      contacts: false,
      angle: 0,
      a: { frame: { local: support }, x: 1, y: 0.25 },
      b: pin.on(part, at(0, -0.25)),
    }),
  );
  const link = read().connection(key)!;
  for (const kick of [
    false,
    null,
    0,
    { ...impulse, y: { unit: "N s", value: 1e41 } },
  ]) {
    let refused = false;
    try {
      new Departure(link, part, kick as never);
    } catch {
      refused = true;
    }
    check(refused, "malformed or unrepresentable departure");
  }
  const ticket = new Departure(link, part, impulse);
  check(
    !w.edit((d) => d.submit(port, "direct", ticket as never, (q) => q))
      .accepted,
    "irrevocable direct departure",
  );
  const gate = result(w.install({ id: Symbol(), initial: false }));
  result(releaseWhenClear(w, state, port, ticket, accepted(gate)));
  result(w.time.advance(5));
  const original = read(),
    p = original.get(part)!,
    m = original.get(support)!;
  const armX = 0.25 * Math.sin(p.angle),
    armY = -0.25 * Math.cos(p.angle);
  check(
    p.x !== 0 && p.angle !== 0 && !original.openings.size,
    "wait did not travel",
  );
  const duplicate = result(
    releaseWhenClear(
      w,
      state,
      port,
      ticket,
      accepted(gate, (v) => !v),
    ),
  );
  check(
    !w.time.advance(1).accepted &&
      read() === original &&
      read().connection(key) === link,
    "blocked waiter spent a different clearance",
  );
  result(w.edit(duplicate.withdraw));
  result(w.set(gate, true));
  result(w.time.advance(1));
  const receipt = read().openings.get(ticket)!;
  expect(receipt.at.x, p.x + armX);
  expect(receipt.at.y, p.y + armY);
  expect(receipt.velocity.xPerSecond, p.vx - p.spin * armY);
  expect(receipt.velocity.yPerSecond, p.vy + p.spin * armX);
  expect(receipt.supportImpulse.angular.value, 2 * (p.y + armY - m.y));
  expect(read().get(part)!.vx, p.vx + 2);
  expect(read().get(support)!.vx, m.vx - 1);
  result(w.dispose());
}
