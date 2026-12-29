import {
  centroid,
  connectedRegions,
  current,
  whole,
  exchange,
} from "@promptctl/candymotion";
import {
  dividePlate,
  separating,
  type Body,
  type BodyId,
  type AssemblyFrame,
} from "@promptctl/candymotion/rapier";
import { at, plate } from "./plate.js";
import { R, setup, expect, force, impulse, copy } from "./rapier-load.js";
import { panel, carrier, cracks } from "./rapier-panel.js";
import { centre } from "./rapier-star.js";
import { result } from "./result.js";
import { ms } from "./drive.js";
import { counted, nativeCost } from "./rapier-counters.js";

function square(x: number, fixed = true): Body {
  return {
    id: Symbol("peer"),
    x,
    y: 0,
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    motion: fixed ? { kind: "fixed" } : { kind: "dynamic", density: 1 },
  };
}

// Two balanced pulls leave the declared end motion unchanged. The right
// child receives the first independent impulse on the following interval.
function flight(angle: number, reverse: boolean, x: number, dt: number) {
  const spin = 6 / 7;
  const s = panel(
    {
      ...carrier,
      x: 3.5,
      y: -2,
      angle: angle - (spin * dt) / 1000,
      motion: { ...carrier.motion, vx: 2, spin },
    },
    [],
    reverse,
    dt,
  );
  const { w, port, id, read } = s;
  const before = s.graph();
  const [failure] = result(s.pull("both"));
  const reader = result(w.subscribe(failure));
  result(
    w.edit((d) =>
      d.submit(
        port,
        "balance",
        force(id, { frame: { local: id }, x: 1.5, y: 0 }, -24),
        copy,
      ),
    ),
  );
  const prior = w.revision;
  const split = w.time.advance(1);
  result(split);
  const frame = read();
  const events = reader
    .read()
    .flatMap((e) => (e.kind === "occurrence" ? [cracks.read(e)!] : []));
  const shares = split.bindings(failure)[0]?.result;
  if (
    !shares ||
    events.length !== 2 ||
    new Set(events.map((e) => e.actuator)).size !== 2 ||
    !before.bonds.every((edge) =>
      events.some(
        (e) =>
          e.connection === edge.id &&
          e.pull.value === 12 &&
          e.interval.end.value === 1,
      ),
    ) ||
    shares.length !== 2 ||
    split.revision !== prior + 1 ||
    split.transfers.filter((t) => t.kind === "split").length !== 1 ||
    split.transfers.length !== 4 ||
    split.transfers.some((t) => t.revision !== split.revision) ||
    w.read(s.stock).accepted ||
    frame.get(id) ||
    frame.canReceive(id) ||
    !frame.participated(id)
  )
    throw Error("missing or repeated material");
  for (const ref of shares) {
    const { material, kg, body } = result(w.read(ref));
    if (
      kg !== 6 ||
      !before.regions.includes(material) ||
      Object.is(body, material) ||
      !frame.get(body) ||
      frame.participated(body) ||
      !frame.canReceive(body)
    )
      throw Error("wrong material assignment");
  }
  if (
    w.edit((d) => d.submit(port, "stale", impulse(id, centre(id)), copy))
      .accepted
  )
    throw Error("a retired carrier took a second load");
  const [left, right] = s.division.parts
    .slice()
    .sort((a, b) => centroid(a.region).x - centroid(b.region).x)
    .map((p) => frame.member(p.key)!);
  for (const [part, sign] of [
    [left, -1],
    [right, 1],
  ] as const) {
    const pose = frame.get(part)!;
    expect(pose.x, 3.5 + (2 * dt) / 1000 + ((sign * 7) / 6) * Math.cos(angle));
    expect(pose.y, -2 + ((sign * 7) / 6) * Math.sin(angle));
    expect(pose.vx, 2 - sign * Math.sin(angle));
    expect(pose.vy, sign * Math.cos(angle));
    expect(pose.spin, spin);
  }
  if (x) {
    const hit = impulse(right, centre(right), x * Math.cos(angle));
    result(
      w.edit((d) =>
        d.submit(
          port,
          "outboard",
          { ...hit, y: { unit: "N s", value: x * Math.sin(angle) } },
          copy,
        ),
      ),
    );
  }
  const next = w.time.advance(1);
  result(next);
  const a = read().get(left)!;
  const changed = (id: BodyId) => {
    const old = frame.get(id)!,
      now = read().get(id)!;
    return (
      (now.vx - old.vx) * Math.cos(angle) + (now.vy - old.vy) * Math.sin(angle)
    );
  };
  if (x < 0) {
    if (
      changed(left) > -0.45 ||
      !next.transfers.some((t) => t.kind === "solved")
    )
      throw Error("the new seam cannot carry contact");
  } else {
    expect(changed(left), 0);
    expect(changed(right), x / 6);
    if (next.transfers.some((t) => t.kind === "solved"))
      throw Error("spurious reaction");
  }
  for (const c of read().contacts)
    if (
      c.kind !== "overlap" &&
      c.patches.some((p) => p.points.some((q) => q.separation < -1e-5))
    )
      throw Error("children penetrate");
  const path = [a];
  for (let step = 1; step < 6; step++) {
    result(w.time.advance(1));
    path.push(read().get(left)!);
  }
  result(w.dispose());
  return JSON.stringify(path);
}
for (const reverse of [false, true])
  for (const angle of [0, Math.PI / 2]) {
    const dt = reverse ? 5 : 10;
    if (flight(angle, reverse, 0, dt) !== flight(angle, reverse, 6, dt))
      throw Error("outward kick moved sibling");
    flight(angle, reverse, -6, dt);
  }

// An already submitted peer pulse reaches the peer across the split.
{
  const sleeping = square(40, false),
    peer = square(20, false);
  const cost = nativeCost();
  const s = panel(
    {
      ...carrier,
      shape: { ...carrier.shape, metresPerUnit: 2 },
      motion: { ...carrier.motion, density: 2 },
    },
    [sleeping, peer],
    false,
    10,
    { ...R, ...counted(R, () => cost) },
  );
  const { w, id, read, port } = s;
  result(w.time.advance(120));
  const quiet = read().get(read().member(sleeping.id)!)!,
    mover = read().member(peer.id)!;
  result(s.pull("upper"));
  if (s.pull("upper").accepted || s.pull("lower").accepted)
    throw Error("duplicate batch");
  result(w.time.advance(1));
  if (
    !quiet.sleeping ||
    s.graph().bonds.length !== 1 ||
    connectedRegions(s.graph()).length !== 1 ||
    read().member(carrier.id) !== id
  )
    throw Error("premature separation");
  expect(s.pose().vx, 0.12 / 96);
  expect(s.pose().spin, -0.36 / 1280);
  result(
    w.edit((d) => d.submit(port, "peer", impulse(mover, centre(mover)), copy)),
  );
  const [last] = result(s.pull("lower"));
  const paid = w.time.advance(1);
  result(paid);
  if (
    read().get(quiet.id) !== quiet ||
    read().get(id) ||
    paid.transfers.length !== 3 ||
    paid.transfers.filter((t) => t.source === "peer").length !== 1 ||
    cost.bodies !== 5
  )
    throw Error("lost peer or double allocation");
  expect(read().get(mover)!.vx, 1);
  for (const share of paid.bindings(last)[0]!.result)
    expect(result(w.read(share)).kg, 48);
  result(w.dispose());
}

// Reserve the carrier and future names through every pending inbox check.
{
  const peer = { ...carrier, x: 20, id: Symbol() };
  const { w, port, state, read, id } = setup([carrier, peer]);
  const other = read().member(peer.id)!;
  const divide = (id: BodyId) => dividePlate(id, plate, at(2, 0), at(2, 4));
  const plan = divide(id);
  const submit = (body: BodyId, cut: typeof plan) =>
    w.edit((d) =>
      d.submit(port, "part", separating(force(body, centre(body)), cut), copy),
    );
  result(submit(id, plan));
  const revision = w.revision;
  if (
    submit(other, plan).accepted ||
    submit(id, divide(id)).accepted ||
    w.set(state, {
      kind: "add",
      body: { ...square(40), id: plan.parts[1].key },
    }).accepted ||
    w.revision !== revision
  )
    throw Error("conflicting successors");
  result(w.set(state, { kind: "add", body: square(40) }));
  result(submit(other, divide(other)));
  const split = w.time.advance(1);
  result(split);
  if (split.transfers.length !== 2 || read().get(id) || read().get(other))
    throw Error("lost independent division");
  result(w.dispose());
}

// At t=1 the former obstacle leaves and a new stop joins. At t=2 the
// carrier has delivered the impulse and the children have only just appeared.
function impact(mode: "child" | "foreign" | "clean" | "opening") {
  const cost = nativeCost();
  const standby = square(80);
  const s = panel(carrier, [standby], true, 10, {
    ...R,
    ...counted(R, () => cost),
  });
  const { w, port, state, read, id } = s;
  result(w.time.advance(1));
  const retired = read().member(standby.id)!;
  const stop = square(mode === "opening" ? 0 : 2.5);
  result(w.set(state, { kind: "replace", id: retired, body: stop }));
  const peer = read().member(stop.id)!;
  const [test] = result(s.pull("both"));
  const history = result(w.subscribe(test));
  result(
    w.edit((d) =>
      d.submit(port, "incident", impulse(id, centre(id), 48), copy),
    ),
  );
  const old = read(),
    initial = s.graph();

  if (mode === "child" || mode === "foreign") {
    // An independent grouped output challenges the actual prepared
    // membership with the same collision and a false participant.
    const target = result(w.install({ id: Symbol(), initial: old }, (v) => v));
    let witnessed = false;
    const contested = whole(target, Object.is, {
      has: (f, key) => f.participated(key),
      exchanges(f) {
        const hit = f.contacts.find((c) => c.kind === "solved");
        const child = f.member(s.division.parts[0].key);
        if (!hit || !child || !f.get(child))
          throw Error("missing real contact or child");
        witnessed = true;
        return [
          exchange(
            mode === "child" ? child : Symbol(),
            peer,
            "impact",
            hit,
            (v) => v,
          ),
        ];
      },
    });
    const [falsify] = result(
      w.edit(
        (d) =>
          [
            d.evolve(
              [contested],
              {
                initial: undefined,
                evolve(next, output: AssemblyFrame) {
                  return { next, output: [output], needs: [] };
                },
              },
              [0],
              [current(state, (f) => f, Object.is)],
              (v) => v,
            ),
          ] as const,
      ),
    );
    const before = w.revision;
    const refused = w.time.elapse(ms(15));
    if (
      refused.accepted ||
      !witnessed ||
      w.revision !== before ||
      w.time.tick.value !== 1 ||
      refused.transfers.length ||
      refused.occurrences.length ||
      history.read().length ||
      w.time.backlog !== 1 ||
      old !== read() ||
      s.graph() !== initial
    )
      throw Error("false debit passed");
    result(w.withdraw(falsify));
  }
  const tick = w.time.elapse(ms(w.time.backlog ? 0 : 15));
  result(tick);
  const f = read();
  const children = s.division.parts.map((p) => f.get(f.member(p.key)!)!);
  if (
    !f.participated(id) ||
    !f.participated(peer) ||
    f.participated(retired) ||
    f.get(id) ||
    f.get(retired) ||
    children.some((p) => f.participated(p.id)) ||
    tick.tick.value !== 2 ||
    w.time.remainder.decimal !== "5" ||
    tick.bindings(test).length !== 1 ||
    history.read().filter((e) => e.kind === "occurrence").length !== 2
  )
    throw Error("wrong solve coverage");
  const receipts = tick.transfers.filter((t) => t.kind === "solved");
  if (mode === "opening") {
    if (receipts.length || f.contacts.length) throw Error("filled the opening");
    for (const child of children) expect(child.vx, 4.02);
  } else {
    const [paid] = receipts;
    const [hit] = f.contacts;
    if (
      receipts.length !== 1 ||
      !paid ||
      hit?.kind !== "solved" ||
      !hit.began ||
      paid.amount !== hit ||
      paid.members?.from !== hit.from ||
      paid.members.to !== hit.to ||
      ![hit.from, hit.to].includes(id) ||
      ![hit.from, hit.to].includes(peer)
    )
      throw Error("wrong collision participants");
    // 48 N s at the centre plus two 12 N pulls across 10 ms.
    expect((hit.to === peer ? 1 : -1) * hit.impulse.x, 48.24);
    for (const child of children) expect(child.vx, 0);
  }
  if (cost.restores !== 1 + Number(mode === "child" || mode === "foreign"))
    throw Error("extra world copy");
  result(w.dispose());
  return JSON.stringify([children, f.contacts]);
}
const uninterrupted = impact("clean");
if (impact("child") !== uninterrupted || impact("foreign") !== uninterrupted)
  throw Error("lost the collision on retry");
impact("opening");
