import {
  centroid,
  accepted,
  dividePlate,
  connectedRegions,
  current,
  whole,
  exchange,
} from "@promptctl/candymotion";
import {
  onCarrier,
  separating,
  type Body,
  type BodyId,
  type AssemblyFrame,
} from "@promptctl/candymotion/rapier";
import { at, plate } from "./plate.js";
import { R, setup, expect, force, impulse, copy } from "./rapier-load.js";
import { panel, carrier, cracks, patternFor } from "./rapier-panel.js";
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
function flight(
  angle: number,
  reverse: boolean,
  x: number,
  dt: number,
  scale = 1,
) {
  const mass = 6 * scale ** 2;
  const spin = 6 / 7;
  const s = panel(
    {
      ...carrier,
      shape: { ...carrier.shape, metresPerUnit: scale },
      x: 3.5,
      y: -2,
      angle: angle - (spin * dt) / 1000,
      motion: { ...carrier.motion, vx: 2, spin },
    },
    [],
    patternFor(reverse),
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
        force(id, { frame: { local: id }, x: 1.5 * scale, y: 0 }, -24),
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
      Math.abs(kg - mass) > 1e-12 ||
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
  const [left, right] = s.plan.division.parts
    .slice()
    .sort((a, b) => centroid(a.region).x - centroid(b.region).x)
    .map((p) => frame.member(s.plan.key(p.id))!);
  for (const [part, sign] of [
    [left, -1],
    [right, 1],
  ] as const) {
    const pose = frame.get(part)!;
    expect(
      pose.x,
      3.5 + (2 * dt) / 1000 + ((sign * 7 * scale) / 6) * Math.cos(angle),
    );
    expect(pose.y, -2 + ((sign * 7 * scale) / 6) * Math.sin(angle));
    expect(pose.vx, 2 - sign * scale * Math.sin(angle));
    expect(pose.vy, sign * scale * Math.cos(angle));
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
    expect(changed(right), x / mass);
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

// Rounding the same shared wall differently once sent one sibling
// into motion even when the other was moving away.
for (const scale of [0.9, 0.95, 1.1, 1.27])
  for (const reverse of [false, true]) {
    const angle = scale > 1 ? Math.PI / 4 : 0;
    const kick = 6 * scale ** 2;
    const run = (x: number) => flight(angle, reverse, x, 10, scale);
    if (run(0) !== run(kick)) throw Error("spurious scaled impact");
    run(-kick);
  }

// A missing stock allocator cannot allow a mechanical half-result, even
// when the requested load would open just one bridge. An independent
// split request cannot remove the stock's required carrier either.
for (const missing of ["upper", "both", "foreign"] as const) {
  const s = panel();
  const { id, w, state, port, read } = s;
  const live = s.graph(),
    old = read();
  if (w.set(state, { kind: "remove", id }).accepted)
    throw Error("abandoned the stock");
  const pending = s.pull(missing === "both" ? "both" : "upper");
  if (!pending.accepted) throw Error(pending.cause);
  const [trial] = pending.result;
  const facts = result(w.subscribe(trial));
  if (w.set(s.stock, [live.bonds[1]!.id]).accepted)
    throw Error("changed the reserved stock");
  const offer = separating(force(id, centre(id)), s.plan);
  const other =
    missing === "foreign"
      ? result(
          w.edit(
            (d) =>
              [
                d.contribute(
                  port,
                  { source: "other", decide: () => "once" },
                  copy,
                  [0],
                  [accepted(s.stock, (g) => g.bonds.length)],
                  () => offer,
                  (v) => v,
                ),
              ] as const,
          ),
        )[0]
      : undefined;
  if (!other) result(w.withdraw(trial));
  const step = w.time.elapse(ms(15));
  if (
    step.accepted ||
    w.time.backlog !== 1 ||
    w.time.remainder.decimal !== "5" ||
    step.transfers.length ||
    facts.read().some((e) => e.kind === "occurrence") ||
    read() !== old ||
    s.graph().bonds.length !== 2
  )
    throw Error("unaccounted press");
  if (other) result(w.withdraw(other));
  const restored = other ? trial : result(pending.reattach())[0];
  const reader = result(w.subscribe(restored));
  const retry = w.time.elapse(ms(0));
  result(retry);
  const n = missing === "both" ? 2 : 1;
  if (
    reader.read().filter((e) => e.kind === "occurrence").length !== n ||
    retry.transfers.filter((t) => t.source === "clamp").length !== n ||
    w.time.remainder.decimal !== "5" ||
    Boolean(read().get(id)) !== (n === 1)
  )
    throw Error("lost accepted pulls");
  result(w.dispose());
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
    patternFor(),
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

// With this asymmetric cut the sum of the rounded child masses differs
// from the rounded parent mass by one binary64 step.
{
  const s = panel(
    {
      ...carrier,
      motion: { ...carrier.motion, density: 1.25 },
      shape: { ...carrier.shape, metresPerUnit: 1.1 },
    },
    [],
    dividePlate(plate, at(2.3, 0), at(2.3, 4)),
  );
  const [trial] = result(s.pull("both"));
  const charged = s.w.time.advance(1);
  result(charged);
  const masses = charged
    .bindings(trial)[0]!
    .result.map((r) => result(s.w.read(r)).kg)
    .sort((a, b) => a - b);
  expect(masses[0]!, 8.1675);
  expect(masses[1]!, 9.9825);
  result(s.w.dispose());
}

// A second pressing uses the same pattern. The stock and the issued
// shares, not the region name alone, identify material in each world.
{
  const pattern = patternFor();
  function press() {
    const { w, pull } = panel(carrier, [], pattern);
    const [trial] = result(pull("both"));
    const paid = w.time.advance(1);
    result(paid);
    const [share] = paid.bindings(trial)[0]!.result;
    return { w, share, piece: result(w.read(share)) };
  }
  const a = press(),
    b = press();
  if (
    a.piece.material !== b.piece.material ||
    a.piece.body === b.piece.body ||
    b.w.withdraw(a.share).accepted
  )
    throw Error("mixed stock identities");
  result(a.w.withdraw(a.share));
  if (result(b.w.read(b.share)).kg !== 6) throw Error("lost the second share");
  result(a.w.dispose());
  result(b.w.dispose());
}

// Reserve the carrier and future names through every pending inbox check.
{
  const peer = { ...carrier, x: 20, id: Symbol() };
  const { w, port, state, read, id } = setup([carrier, peer]);
  const other = read().member(peer.id)!;
  const pattern = dividePlate(plate, at(2, 0), at(2, 4));
  const divide = (id: BodyId) => onCarrier(id, pattern);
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
      body: { ...square(40), id: plan.key(plan.division.parts[1].id) },
    }).accepted ||
    w.revision !== revision
  )
    throw Error("conflicting successors");
  result(w.set(state, { kind: "add", body: square(40) }));
  const second = divide(other);
  for (const p of pattern.parts)
    if (plan.key(p.id) === second.key(p.id))
      throw Error("shared a mechanical name");
  result(submit(other, second));
  const split = w.time.advance(1);
  result(split);
  if (split.transfers.length !== 2 || read().get(id) || read().get(other))
    throw Error("lost independent division");
  result(w.dispose());
}

// A command issued from this interval's result addresses the new plate
// even before publication. Its material must come from the same roster.
{
  const { w, state, id, port, read } = setup([carrier]);
  const first = onCarrier(id, patternFor());
  const piece = first.division.parts[0];
  const next = dividePlate(piece.region, at(0, 2), at(4, 2));
  const key = first.key(piece.id);
  const select = {
    initial: 0,
    evolve: (_: number, child: BodyId | undefined) => ({
      next: 0,
      output: child,
      needs: [],
    }),
  };
  result(
    w.edit((d) => {
      d.submit(
        port,
        "start",
        separating(force(id, centre(id), 0), first),
        copy,
      );
      d.transform(
        select,
        [0],
        [current(state, (f) => f.member(key))],
        (v) => v,
        (child, edit, self) => {
          if (!child) throw Error("missing successor");
          edit.submit(
            port,
            "continue",
            separating(force(child, centre(child), 0), onCarrier(child, next)),
            copy,
          );
          edit.withdraw(self);
          return undefined;
        },
      );
    }),
  );
  const born = w.time.advance(1);
  result(born);
  const child = read().member(key);
  if (
    !child ||
    read().get(id) ||
    born.transfers.length !== 1 ||
    born.transfers[0]?.source !== "start"
  )
    throw Error("wrong first division");
  const divided = w.time.advance(1);
  result(divided);
  if (
    read().get(child) ||
    divided.transfers.filter((t) => t.source === "continue").length !== 1
  )
    throw Error("missed second division");
  result(w.dispose());
}

// At t=1 the former obstacle leaves and a new stop joins. At t=2 the
// carrier has delivered the impulse and the children have only just appeared.
function impact(mode: "child" | "foreign" | "clean" | "opening") {
  const cost = nativeCost();
  const standby = square(80);
  const s = panel(carrier, [standby], patternFor(true), 10, {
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
        const child = f.member(s.plan.key(s.plan.division.parts[0].id));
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
  const children = s.plan.division.parts.map(
    (p) => f.get(f.member(s.plan.key(p.id))!)!,
  );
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
