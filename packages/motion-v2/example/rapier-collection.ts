import {
  createTimedWorld,
  worldPoint,
  type Point,
} from "@promptctl/candymotion";
import {
  assemblyWithReception,
  bodyPointVelocity,
  captureLoad,
  captureReception,
  loadRapier,
  reception,
  type AssemblyFrame,
  type InertialBox,
  type BodyId,
  type BodyImpulse,
} from "@promptctl/candymotion/rapier";
import { ms } from "./drive.js";
import { result } from "./result.js";

const R = await loadRapier();
const donorName = Symbol("parcel");
const receiverName = Symbol("collector");
const nearbyName = Symbol("other body");
const shape = { kind: "box", halfWidth: 0.05, halfHeight: 0.25 } as const;

function near(got: number, expected: number, tolerance = 2e-5) {
  if (!(Math.abs(got - expected) < tolerance))
    throw Error(`expected ${expected}, got ${got}`);
}
function impulse(id: BodyId, at: BodyImpulse["at"]): BodyImpulse {
  return {
    target: { id, accepts: "N s" },
    at,
    x: { unit: "N s", value: 2 },
    y: { unit: "N s", value: 0 },
  };
}
function box(id: symbol, x: number, y: number, vx = 0): InertialBox {
  return {
    id,
    x,
    y,
    shape,
    sensor: true,
    motion: {
      kind: "dynamic with mass",
      massProperties: { mass: 1, inertia: 0.25 },
      vx,
    },
  };
}
function fixture(
  start: number,
  y: number,
  action: "collect" | "outlet" = "collect",
) {
  const w = createTimedWorld(Symbol("offset collector"), {
    unit: "simulation ms",
    value: 100,
  });
  const [state, loads, receptions] = result(
    w.edit((d) =>
      assemblyWithReception(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          box(donorName, start, y, 2),
          box(receiverName, 0, 0),
          box(nearbyName, 10, 0, 0.5),
        ],
      }),
    ),
  );
  const read = () => result(w.read(state));
  const donor = read().member(donorName)!;
  const receiver = read().member(receiverName)!;
  const peer = read().member(nearbyName)!;
  const selected = reception({
    parcel: donor,
    pickup: receiver,
    action: { kind: action },
  });
  const send = () =>
    w.edit((d) =>
      d.submit(receptions, "parcel route", selected, captureReception),
    );
  const origin: Point<{ local: typeof receiver }> = {
    frame: { local: receiver },
    x: 0,
    y: 0,
  };
  return {
    w,
    state,
    loads,
    receptions,
    read,
    donor,
    receiver,
    peer,
    selected,
    send,
    origin,
  };
}

function attempt(
  start: number,
  y: number,
  atCentre: boolean,
  refusal: boolean,
  worldCoordinates: boolean,
) {
  const f = fixture(start, y);
  result(f.send());
  const { w, state, read, donor, receiver, peer, origin } = f;
  const before = read();
  let sawCollection = false;
  if (refusal) {
    const veto = result(
      w.connect(
        [
          {
            role: "material",
            accepts: (proposed: AssemblyFrame) => {
              sawCollection ||=
                !proposed.get(donor) &&
                proposed.get(receiver)?.mass?.mass === 2;
              return !!proposed.get(donor);
            },
          },
        ],
        { material: state },
      ),
    );
    const revision = w.revision;
    const no = w.time.elapse(ms(115));
    if (
      no.accepted ||
      no.transfers.length ||
      no.occurrences.length ||
      !sawCollection ||
      w.revision !== revision ||
      read() !== before ||
      read().get(donor)?.mass?.mass !== 1 ||
      read().get(receiver)?.mass?.mass !== 1 ||
      w.time.tick.value !== 0 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "15"
    )
      throw Error("a refused collection changed the accepted material");
    result(w.withdraw(veto));
  }
  const done = w.time.elapse(ms(refusal ? 0 : 115));
  result(done);
  const collected = read();
  const measurement = collected.reception(f.selected);
  const receiving = collected.get(receiver);
  if (
    measurement?.kind !== "collected" ||
    !receiving?.mass ||
    !collected.participated(donor) ||
    collected.canReceive(donor) ||
    collected.get(donor) ||
    collected.member(donorName) ||
    collected.member(receiverName) !== receiver ||
    measurement.donor.id !== donor ||
    collected.get(peer)?.id !== peer ||
    done.transfers.filter((t) => t.source === "parcel route").length !== 1 ||
    done.transfers.filter((t) => t.source === "collection").length !== 1 ||
    w.time.backlog ||
    w.time.remainder.decimal !== "15"
  )
    throw Error("expected exactly one complete accepted collection");
  near(measurement.witness.time.value, start === -0.3 ? 100 : 50, 0.001);
  near(measurement.donor.mass, 1);
  near(measurement.donor.velocity.xPerSecond, 2);
  near(receiving.mass.mass, 2);
  near(receiving.mass.inertia, y === 0 ? 0.505 : 0.525);
  near(receiving.mass.centre.x, -0.05);
  near(receiving.mass.centre.y, y / 2);
  near(receiving.vx, 1);
  near(receiving.spin, y === 0 ? 0 : -0.2 / 0.525);
  near(collected.get(peer)!.x, 10.05);
  if (start === -0.3) {
    if (measurement.steps.length !== 1 || measurement.steps[0]?.value !== 100)
      throw Error("an endpoint collection advanced a native remainder");
    near(receiving.x, 0);
    near(receiving.y, 0);
  } else if (measurement.steps.length !== 2 || Math.abs(receiving.angle) < 0.01)
    throw Error("the survivor did not rotate over the interior remainder");
  if (y && start === -0.3) {
    for (const mark of [origin, worldPoint(receiving, origin)]) {
      const carried = bodyPointVelocity(receiving, mark);
      near(carried.xPerSecond, 0.961905);
      near(carried.yPerSecond, -0.019048);
    }
    for (const mark of [
      receiving.mass.centre,
      worldPoint(receiving, receiving.mass.centre),
    ]) {
      const centre = bodyPointVelocity(receiving, mark);
      near(centre.xPerSecond, 1);
      near(centre.yPerSecond, 0);
    }
  }

  const revision = w.revision;
  if (
    f.send().accepted ||
    w.edit((d) =>
      d.submit(
        f.loads,
        "departed parcel",
        impulse(donor, { frame: "world", x: 0, y: 0 }),
        captureLoad,
      ),
    ).accepted ||
    w.revision !== revision ||
    w.time.backlog
  )
    throw Error("a departed donor can be used again");

  const mark = atCentre ? receiving.mass.centre : origin;
  const at = worldCoordinates ? worldPoint(receiving, mark) : mark;
  result(
    w.edit((d) =>
      d.submit(f.loads, "next strike", impulse(receiver, at), captureLoad),
    ),
  );
  const moved = w.time.advance(1);
  result(moved);
  const later = read().get(receiver)!;
  near(later.vx, 2);
  near(
    later.spin,
    y === 0 ? 0 : atCentre ? receiving.spin : start === -0.3 ? 0 : 0.00355881,
  );
  near(read().get(peer)!.x, 10.1);
  if (
    read().reception(f.selected) ||
    moved.transfers.some((t) => t.source === "collection")
  )
    throw Error("the historical collection applied twice");
  result(w.dispose());
  near(measurement.donor.velocity.xPerSecond, 2);
  near(receiving.mass.mass, 2);
  return later;
}

attempt(-0.3, 0, true, false, false);
for (const [start, centre, worldCoordinates] of [
  [-0.3, true, false],
  [-0.3, false, true],
  [-0.2, false, false],
] as const) {
  const clean = attempt(start, 0.2, centre, false, worldCoordinates);
  const retry = attempt(start, 0.2, centre, true, worldCoordinates);
  if (JSON.stringify(clean) !== JSON.stringify(retry))
    throw Error("recovery changed the collection or next strike");
}

const outside = fixture(-0.3002, 0.2);
result(outside.send());
const late = outside.w.time.advance(1);
result(late);
const untouched = outside.read();
if (
  untouched.reception(outside.selected)?.kind !== "none" ||
  !untouched.get(outside.donor) ||
  untouched.get(outside.receiver)?.mass?.mass !== 1 ||
  late.transfers.some((t) => t.source === "collection")
)
  throw Error("a later donor was collected at the closed horizon");
result(outside.w.dispose());

const outlet = fixture(-0.3, 0.2, "outlet");
result(outlet.send());
const drained = outlet.w.time.advance(1);
result(drained);
const end = outlet.read();
const debit = end.reception(outlet.selected);
if (
  debit?.kind !== "exited" ||
  end.get(outlet.donor) ||
  debit.donor.id !== outlet.donor ||
  debit.donor.mass !== 1 ||
  debit.donor.velocity.xPerSecond !== 2 ||
  end.get(outlet.receiver)?.mass?.mass !== 1 ||
  end.get(outlet.receiver)?.vx !== 0 ||
  drained.transfers.some((entry) => entry.source === "collection")
)
  throw Error("the external outlet changed a local receiver balance");
result(outlet.w.dispose());

// An impossible mass sum is known from the current bodies, before any
// admission or native advance can consume a doomed request.
const enormous = createTimedWorld(Symbol("native mass limit"), {
  unit: "simulation ms",
  value: 100,
});
const heavy = (id: symbol, x: number, vx: number): InertialBox => ({
  id,
  x,
  y: 0,
  shape,
  sensor: true,
  motion: {
    kind: "dynamic with mass",
    massProperties: { mass: 1.8e38, inertia: 0.25 },
    vx,
  },
});
const [state, , port] = result(
  enormous.edit((d) =>
    assemblyWithReception(d, R, {
      gravity: { x: 0, y: 0 },
      bodies: [heavy(donorName, -0.3, 2), heavy(receiverName, 0, 0)],
    }),
  ),
);
const prior = result(enormous.read(state));
const two = reception({
  parcel: prior.member(donorName)!,
  pickup: prior.member(receiverName)!,
  action: { kind: "collect" },
});
const stamp = enormous.revision;
if (
  enormous.edit((d) =>
    d.submit(port, "out of native range", two, captureReception),
  ).accepted ||
  result(enormous.read(state)) !== prior ||
  enormous.revision !== stamp ||
  enormous.time.backlog
)
  throw Error("an unrepresentable mass sum entered the inbox");
result(enormous.dispose());

// The same receiver can collect again. Its previously accepted mass and
// central inertia must participate once in the next combined result.
const relay = createTimedWorld(Symbol("two parcels"), {
  unit: "simulation ms",
  value: 100,
});
const laterName = Symbol("later parcel");
const [route, , inbox] = result(
  relay.edit((d) =>
    assemblyWithReception(d, R, {
      gravity: { x: 0, y: 0 },
      bodies: [
        box(donorName, -0.3, 0, 2),
        box(receiverName, 0, 0),
        box(laterName, -0.5, 0, 3),
      ],
    }),
  ),
);
const initial = result(relay.read(route));
const retained = initial.member(receiverName)!;
for (const name of [donorName, laterName]) {
  const parcel = initial.member(name)!;
  const receive = reception({
    parcel,
    pickup: retained,
    action: { kind: "collect" },
  });
  result(
    relay.edit((d) =>
      d.submit(inbox, "arriving parcel", receive, captureReception),
    ),
  );
  result(relay.time.advance(1));
  const reading = result(relay.read(route));
  if (
    reading.reception(receive)?.kind !== "collected" ||
    reading.member(receiverName) !== retained ||
    reading.get(parcel)
  )
    throw Error(
      "the receiver did not keep its lifetime across both collections",
    );
}
const combined = result(relay.read(route)).get(retained)!;
near(combined.mass!.mass, 3);
near(combined.mass!.inertia, 0.756666667);
near(combined.mass!.centre.x, -0.066666667);
near(combined.vx, 5 / 3);
near(combined.spin, 0);
result(relay.dispose());

// An accepted pending request survives an unrelated edit while its named
// receiver cannot be replaced underneath it.
const queued = fixture(-0.3, 0.2);
result(queued.send());
const heldFrame = queued.read();
const swap = queued.w.set(queued.state, {
  kind: "replace",
  id: queued.receiver,
  body: {
    id: receiverName,
    x: 9,
    y: 0,
    shape,
    sensor: true,
    motion: { kind: "dynamic", density: 20 },
  },
});
if (swap.accepted || queued.read() !== heldFrame)
  throw Error("a later edit redirected the pending collection");
result(
  queued.w.set(queued.state, {
    kind: "add",
    body: {
      id: Symbol("independent addition"),
      x: 50,
      y: 0,
      shape,
      motion: { kind: "fixed" },
    },
  }),
);
const paid = queued.w.time.advance(1);
result(paid);
const paidFrame = queued.read();
if (
  paidFrame.member(receiverName) !== queued.receiver ||
  paidFrame.reception(queued.selected)?.kind !== "collected" ||
  paidFrame.get(queued.receiver)?.mass?.mass !== 2 ||
  paid.transfers.filter((t) => t.source === "parcel route").length !== 1
)
  throw Error("the original queued request was lost after the topology edit");
result(queued.w.dispose());

function continuingForce(refusal: boolean) {
  const f = fixture(-0.2, 0.2);
  const { w, state, read, donor, receiver, loads } = f;
  result(f.send());
  result(
    w.edit((d) => {
      for (const id of [donor, receiver])
        d.submit(
          loads,
          "continuous material load",
          {
            target: { id, accepts: "N" },
            at: { frame: { local: id }, x: 0, y: 0 },
            x: { unit: "N", value: 20 },
            y: { unit: "N", value: 0 },
          },
          captureLoad,
        );
    }),
  );
  const before = read();
  if (refusal) {
    const veto = result(
      w.connect(
        [
          {
            role: "donor",
            accepts: (p: AssemblyFrame) => Boolean(p.get(donor)),
          },
        ],
        {
          donor: state,
        },
      ),
    );
    const stopped = w.time.elapse(ms(115));
    if (
      stopped.accepted ||
      stopped.transfers.length ||
      read() !== before ||
      w.time.backlog !== 1
    )
      throw Error("a refused collection changed the active forces or bodies");
    result(w.withdraw(veto));
  }
  const paid = w.time.elapse(ms(refusal ? 0 : 115));
  result(paid);
  const frame = read();
  const collected = frame.reception(f.selected);
  if (
    collected?.kind !== "collected" ||
    frame.get(donor) ||
    paid.transfers.filter((r) => r.source === "continuous material load")
      .length !== 2 ||
    paid.transfers.filter((r) => r.source === "collection").length !== 1 ||
    w.time.backlog ||
    w.time.remainder.decimal !== "15"
  )
    throw Error("the continuous load or collection did not settle once");
  near(collected.witness.time.value, 50, 0.001);
  const pose = frame.get(receiver)!;
  near(pose.vx, 2.5);
  near(pose.spin, -0.1 / 0.525);
  near(frame.get(f.peer)!.x, 10.05);
  result(w.dispose());
  return pose;
}

const continuous = continuingForce(false);
const retriedContinuous = continuingForce(true);
for (const prop of ["x", "y", "vx", "vy", "angle", "spin"] as const)
  if (continuous[prop] !== retriedContinuous[prop])
    throw Error("retry changed the force about the new mass centre");
