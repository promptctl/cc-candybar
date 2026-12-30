import { claim, createTimedWorld, worldPoint } from "@promptctl/candymotion";
import {
  assembly,
  assemblyWithReception,
  captureLoad,
  captureReception,
  contactOf,
  loadRapier,
  reception,
  type AssemblyFrame,
  type Body,
  type BodyForce,
  type BodyId,
  type BodyImpulse,
  type ConnectionId,
  type InertialBox,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { result } from "./result.js";

const R = await loadRapier();
const box = { kind: "box", halfWidth: 0.1, halfHeight: 0.1 } as const;
const parcelName = Symbol("parcel");
const pickupName = Symbol("pickup");
const fallingName = Symbol("falling sample");
const movingName = Symbol("loaded sample");
const strikerName = Symbol("contact sample");
const wallName = Symbol("contact wall");
const otherName = Symbol("other owner sample");
const key = Symbol("fixed catch");

function near(got: number, expected: number, tolerance = 2e-5) {
  if (!(Math.abs(got - expected) <= tolerance))
    throw Error(`expected ${expected}, got ${got}`);
}
function equal(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b))
    throw Error("the retried motion changed");
}
function body(id: symbol, x: number, y: number, vx = 0): Body {
  return {
    id,
    x,
    y,
    shape: box,
    motion: { kind: "dynamic", density: 25, vx },
    friction: 0,
  };
}

function impulse(id: BodyId, value: number, y = 0): BodyImpulse {
  return {
    target: { id, accepts: "N s" },
    at: { frame: { local: id }, x: 0, y },
    x: { unit: "N s", value },
    y: { unit: "N s", value: 0 },
  };
}
function force(id: BodyId, value: number, y = 0): BodyForce {
  return {
    target: { id, accepts: "N" },
    at: { frame: { local: id }, x: 0, y },
    x: { unit: "N", value },
    y: { unit: "N", value: 0 },
  };
}
function fixture(blocked = false, striker = false) {
  const w = createTimedWorld(Symbol("reception trial"), {
    unit: "simulation ms",
    value: 100,
  });
  const gravity = { x: 0, y: -10 };
  const bodies: Body[] = [
    { ...body(parcelName, -0.6, 0, 12), sensor: !blocked },
    { ...body(pickupName, 0, 0, 2), sensor: true },
    body(fallingName, 100, 5),
    body(movingName, 0, -5),
  ];
  if (blocked)
    bodies.push({
      id: Symbol("stop"),
      x: -0.3,
      y: 0,
      shape: { ...box, halfWidth: 0.05, halfHeight: 2 },
      motion: { kind: "fixed" },
      friction: 0,
    });
  if (striker)
    bodies.push(
      { ...body(strikerName, 11.8, 4, 4), restitution: 1 },
      {
        id: wallName,
        x: 12,
        y: 4,
        shape: { ...box, halfHeight: 2 },
        motion: { kind: "fixed" },
        friction: 0,
        restitution: 1,
      },
    );
  const [state, port, receptions, events, separate] = result(
    w.edit((d) => {
      const [state, port, receptions, events] = assemblyWithReception(d, R, {
        gravity,
        solverIterations: 4,
        bodies,
      });
      const [separate] = assembly(d, R, {
        gravity,
        solverIterations: 4,
        bodies: [body(otherName, -10, 5)],
      });
      return [state, port, receptions, events, separate] as const;
    }),
  );
  const read = () => result(w.read(state));
  const id = (name: symbol) => read().member(name)!;
  const parcel = id(parcelName);
  const pickup = id(pickupName);
  const request = reception({
    parcel,
    pickup,
    action: { kind: "latch", key, contacts: false },
  });
  const [slot, claimOwner] = result(
    w.edit((d) => {
      const slot = d.slot({ id: Symbol("picked slot"), initial: pickup });
      const owner = d.connect([claim("destination"), "assembly"], {
        destination: slot,
        assembly: state,
      });
      return [slot, owner] as const;
    }),
  );
  const reserved = result(w.claimAt(slot));
  if (reserved?.owner !== claimOwner) throw Error("missing pickup claim");
  function checkClaim() {
    const claim = result(w.claimAt(slot));
    if (
      claim?.owner !== claimOwner ||
      claim.endpoints.length !== reserved!.endpoints.length ||
      claim.endpoints.some(
        (end, i) => end.endpoint !== reserved!.endpoints[i]?.endpoint,
      )
    )
      throw Error("the independent reservation changed");
  }
  function submit(extra = 0, moving = false) {
    const target = id(movingName);
    return w.edit((d) => {
      d.submit(receptions, "scheduled pickup", request, captureReception);
      if (extra)
        d.submit(port, "changed approach", impulse(parcel, extra), captureLoad);
      if (moving) {
        d.submit(port, "independent impulse", impulse(target, 1), captureLoad);
        d.submit(port, "independent force", force(target, 2), captureLoad);
      }
    });
  }
  function guard(accepts: (reading: AssemblyFrame) => boolean) {
    return result(w.connect([{ role: "trial", accepts }], { trial: state }));
  }
  function snapshot() {
    const frame = read();
    const peer = result(w.read(separate));
    return [
      ...bodies.map(({ id }) => frame.get(frame.member(id)!)),
      peer.get(peer.member(otherName)!),
    ];
  }
  return {
    w,
    state,
    port,
    receptions,
    events,
    separate,
    read,
    id,
    request,
    parcel,
    pickup,
    submit,
    checkClaim,
    guard,
    snapshot,
  };
}

function regular(blocked: boolean, refuseNext: boolean) {
  const f = fixture(blocked);
  const { w, read, id, request, parcel, pickup, receptions } = f;
  const other = result(w.read(f.separate)).member(otherName)!;
  const foreign = reception({ parcel, pickup: other, action: request.action });
  const revision = w.revision;
  const invalid = w.edit((d) =>
    d.submit(receptions, "other owner", foreign, captureReception),
  );
  if (invalid.accepted || w.revision !== revision || w.time.backlog)
    throw Error("a foreign endpoint entered the assembly inbox");
  result(f.submit(0, true));
  const same = w.edit((d) =>
    d.submit(receptions, "duplicate reception", request, captureReception),
  );
  if (same.accepted) throw Error("two attempts shared the reception interval");
  const advanced = w.time.advance(1);
  result(advanced);
  const frame = read();
  const trial = frame.reception(request);
  if (!trial || trial.kind !== (blocked ? "miss" : "latched"))
    throw Error("unexpected reception result");
  near(trial.witness.time.value, 40, 0.001);
  near(trial.steps[0]!.value, 40, 0.001);
  near(trial.steps[1]!.value, 60, 0.001);
  if (trial.steps.length !== 2 || w.time.tick.value !== 1)
    throw Error("public time followed private substeps");
  near(frame.get(id(fallingName))!.y, 4.9435);
  near(frame.get(id(fallingName))!.vy, -1);
  near(frame.get(id(movingName))!.x, 0.1113);
  near(frame.get(id(movingName))!.vx, 1.2);
  near(result(w.read(f.separate)).get(other)!.y, 4.9375);
  const latches = advanced.transfers.filter(
    (entry) => entry.source === "latch",
  );
  if (trial.kind === "latched") {
    near(trial.witness.separation, 0);
    near(trial.witness.relative.xPerSecond, 10);
    near(frame.get(parcel)!.x, 0.3);
    near(frame.get(pickup)!.x, 0.5);
    near(frame.get(parcel)!.vx, 7);
    near(frame.get(pickup)!.vx, 7);
    if (
      frame.connection(key)?.id !== trial.connection.id ||
      latches.length !== 1
    )
      throw Error("latch record lost its accepted connection");
  } else if (
    trial.witness.separation < 0.3 ||
    frame.connection(key) ||
    latches.length
  )
    throw Error("the blocked forecast still authorized a latch");
  f.checkClaim();

  if (refuseNext) {
    const before = w.revision;
    const gate = f.guard((proposed) => proposed === frame);
    const no = w.time.elapse(ms(100));
    if (
      no.accepted ||
      no.transfers.length ||
      no.occurrences.length ||
      read() !== frame ||
      w.time.tick.value !== 1 ||
      w.time.backlog !== 1 ||
      w.revision !== before + 1
    )
      throw Error("next-step refusal changed the accepted branch");
    result(w.withdraw(gate));
  }
  const next = refuseNext ? w.time.elapse(ms(0)) : w.time.advance(1);
  result(next);
  if (
    next.transfers.some((e) => e.source === "latch") ||
    read().reception(request)
  )
    throw Error("recovery reissued a completed reception");
  near(read().get(id(fallingName))!.y, 4.78100014);
  near(read().get(id(fallingName))!.vy, -2);
  f.checkClaim();
  const sample = f.snapshot();
  result(w.dispose());
  return sample;
}

for (const blocked of [false, true])
  equal(regular(blocked, false), regular(blocked, true));

function retry(changed: boolean, veto: boolean) {
  const f = fixture(false, !changed);
  const { w, read, id, request, parcel, pickup, port, state } = f;
  result(f.submit(changed && !veto ? -5 : 0));
  const prior = read();
  let speculative: ConnectionId | undefined;
  if (veto) {
    const guard = f.guard((frame) => {
      speculative = frame.connection(key)?.id;
      return !speculative;
    });
    const refused = w.time.elapse(ms(115));
    if (
      refused.accepted ||
      read() !== prior ||
      w.time.tick.value !== 0 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "15" ||
      refused.occurrences.length ||
      refused.transfers.length ||
      !speculative
    )
      throw Error("failed latch escaped its private solve");
    f.checkClaim();
    if (w.set(state, { kind: "release", id: speculative }).accepted)
      throw Error("a proposed connection granted release authority");
    result(
      w.edit((d) => {
        d.withdraw(guard);
        if (changed)
          d.submit(port, "changed approach", impulse(parcel, -5), captureLoad);
      }),
    );
  }
  const accepted = w.time.elapse(ms(veto ? 0 : 115));
  result(accepted);
  const frame = read();
  const outcome = frame.reception(request);
  if (
    outcome?.kind !== "latched" ||
    outcome.connection.id === speculative ||
    w.time.backlog ||
    w.time.remainder.decimal !== "15" ||
    w.time.tick.value !== 1
  )
    throw Error("retry did not publish one fresh latch");
  if (
    accepted.transfers.filter((e) => e.source === "scheduled pickup").length !==
    1
  )
    throw Error("the pending reception did not deliver once");
  near(outcome.witness.time.value, changed ? 80 : 40, 0.001);
  near(outcome.witness.relative.xPerSecond, changed ? 5 : 10);
  near(frame.get(parcel)!.x, changed ? 0.05 : 0.3);
  near(frame.get(pickup)!.x, changed ? 0.25 : 0.5);
  near(frame.get(parcel)!.vx, changed ? 4.5 : 7);
  f.checkClaim();

  if (!changed) {
    const striker = id(strikerName),
      wall = id(wallName);
    const ownHit = (event: (typeof frame.contacts)[number]) =>
      (event.from === striker && event.to === wall) ||
      (event.from === wall && event.to === striker);
    const hits = frame.contacts.filter(ownHit);
    if (hits.length !== 1 || hits[0]?.kind !== "solved")
      throw Error("lost the impact in the earlier substep");
    const hit = hits[0];
    near(hit.offset.value, 40, 0.001);
    const applied = hit.from === striker ? -hit.impulse.x : hit.impulse.x;
    near(applied, frame.get(striker)!.vx - 4);
    const impact = accepted.occurrences.find((e) => {
      const measured = contactOf(e);
      return measured && ownHit(measured);
    });
    const records = accepted.transfers.filter(
      (entry) => entry.kind === "solved" && entry.amount === hit,
    );
    if (
      !impact ||
      impact.offset.value >= 100 ||
      records.length !== 1 ||
      accepted.transfers.indexOf(records[0]!) >
        accepted.transfers.findIndex((e) => e.source === "latch")
    )
      throw Error("the first substep lost its evidence time or order");
  }

  const mark = outcome.connection.a;
  const start = worldPoint(frame.get(parcel)!, mark);
  result(
    w.edit((d) =>
      d.submit(
        port,
        "turn the accepted pair",
        impulse(parcel, 2, 0.1),
        captureLoad,
      ),
    ),
  );
  result(w.time.advance(1));
  const turned = read();
  const retained = turned.connection(key);
  if (
    retained?.id !== outcome.connection.id ||
    retained.a !== mark ||
    Math.abs(turned.get(parcel)!.angle) <= 1e-4
  )
    throw Error("the retained mark did not rotate with its body");
  const carried = worldPoint(turned.get(parcel)!, mark);
  if (Math.hypot(start.x - carried.x, start.y - carried.y) < 0.05)
    throw Error("the retained mark did not follow the moving body");
  result(w.set(state, { kind: "release", id: outcome.connection.id }));
  if (
    read().connection(key) ||
    !read().get(parcel) ||
    !read().get(pickup) ||
    w.set(state, { kind: "release", id: outcome.connection.id }).accepted
  )
    throw Error("ordinary release lost a body or reused the link");
  const sample = f.snapshot();
  result(w.dispose());
  return sample;
}
for (const changed of [false, true])
  equal(retry(changed, false), retry(changed, true));

const routed = fixture();
const { w: routing, request, port, receptions, events, parcel } = routed;
const at = routing.revision;
const wrongLoad = routing.edit((d) => {
  // @ts-expect-error A load inlet cannot receive a reception request.
  d.submit(port, "wrong", request, captureReception);
});
const changed = impulse(parcel, 1);
const wrongReception = routing.edit((d) => {
  // @ts-expect-error A reception inlet cannot receive a point load.
  d.submit(receptions, "wrong", changed, captureLoad);
});
const wrongEvents = routing.edit((d) => {
  // @ts-expect-error The event handle conveys no receiving authority.
  d.submit(events, "wrong", request, captureReception);
});
if (
  wrongLoad.accepted ||
  wrongReception.accepted ||
  wrongEvents.accepted ||
  routing.revision !== at ||
  routing.time.backlog
)
  throw Error("an incompatible route entered the assembly inbox");
result(routing.dispose());

const free = fixture();
result(free.w.time.advance(1));
// Declining to submit leaves free flight. Attaching now cannot alter this step.
near(free.read().get(free.parcel)!.x, 0.6);
near(free.read().get(free.pickup)!.x, 0.2);
near(free.read().get(free.parcel)!.vx, 12);
near(free.read().get(free.pickup)!.vx, 2);
if (free.read().connection(key))
  throw Error("a claim alone created an attachment");
result(
  free.w.set(free.state, {
    kind: "fasten",
    key,
    angle: 0,
    contacts: false,
    a: { frame: { local: free.parcel }, x: 0.1, y: 0 },
    b: { frame: { local: free.pickup }, x: -0.1, y: 0 },
  }),
);
near(free.read().get(free.parcel)!.vx, 12);
near(free.read().get(free.pickup)!.vx, 2);
result(free.w.dispose());

for (const kind of ["latch", "collect"] as const) {
  const w = createTimedWorld(Symbol("torque during reception"), {
    unit: "simulation ms",
    value: 100,
  });
  const sensor = (id: symbol, x: number, vx: number): InertialBox => ({
    id,
    x,
    y: 0,
    shape: { kind: "box", halfWidth: 0.0625, halfHeight: 0.125 },
    motion: {
      kind: "dynamic with mass",
      massProperties: { mass: 1, inertia: 0.25 },
      vx,
    },
    sensor: true,
  });
  const [state, port, requests] = result(
    w.edit((d) =>
      assemblyWithReception(d, R, {
        gravity: { x: 0, y: 0 },
        solverIterations: 4,
        bodies: [sensor(parcelName, -0.375, 9), sensor(pickupName, 0, 1)],
      }),
    ),
  );
  const start = result(w.read(state));
  const parcel = start.member(parcelName)!;
  const pickup = start.member(pickupName)!;
  const offer = reception({
    parcel,
    pickup,
    action: kind === "collect" ? { kind } : { kind, key, contacts: false },
  });
  result(
    w.edit((d) => {
      d.submit(requests, "receive translating boxes", offer, captureReception);
      for (const [id, sign] of [
        [parcel, 1],
        [pickup, -1],
      ] as const) {
        d.submit(port, "upper force", force(id, sign * 16, 0.125), captureLoad);
        d.submit(
          port,
          "lower force",
          force(id, -sign * 16, -0.125),
          captureLoad,
        );
      }
    }),
  );
  const accepted = w.time.advance(1);
  result(accepted);
  const end = result(w.read(state));
  const measured = end.reception(offer);
  if (
    measured?.kind !== "miss" ||
    measured.steps.map((step) => step.value).join() !== "31.25,68.75" ||
    measured.witness.separation >= 2e-5 ||
    end.connection(key) ||
    end.get(parcel)?.mass?.mass !== 1 ||
    end.get(pickup)?.mass?.mass !== 1 ||
    accepted.transfers.some((e) => e.kind === "solved")
  )
    throw Error("a rotating encounter authorized reception");
  near(end.get(parcel)!.spin, -1.6);
  near(end.get(pickup)!.spin, 1.6);
  result(w.dispose());
}
