import { createTimedWorld } from "@promptctl/candymotion";
import {
  assembly,
  type Body,
  type Contact,
} from "@promptctl/candymotion/rapier";
import { R } from "./rapier-load.js";
import { result } from "./result.js";
import { step } from "./drive.js";

const floor: Body = {
  id: Symbol("floor"),
  x: 0,
  y: -0.25,
  motion: { kind: "fixed" },
  shape: { kind: "box", halfWidth: 6, halfHeight: 0.25 },
};
const box: Body = {
  id: Symbol("falling"),
  x: 0,
  y: 2,
  motion: { kind: "dynamic", density: 1 },
  shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
};
function drop(body: Body, support: Body, gravity: number) {
  const w = createTimedWorld(Symbol(), step);
  const [state] = result(
    w.edit((d) =>
      assembly(d, R, {
        gravity: { x: 0, y: gravity },
        bodies: [body, support],
      }),
    ),
  );
  const read = () => result(w.read(state));
  const a = read().member(body.id)!,
    b = read().member(support.id)!;
  function through(tick: number) {
    result(w.time.advance(tick - w.time.tick.value));
    return read();
  }
  function first(tick: number) {
    const { contacts } = through(tick);
    const [fact] = contacts;
    if (
      contacts.length !== 1 ||
      !fact ||
      fact.interval.start.value !== tick - 1 ||
      fact.interval.end.value !== tick ||
      !(
        (fact.from === a && fact.to === b) ||
        (fact.from === b && fact.to === a)
      )
    )
      throw Error("contact attribution");
    return fact;
  }
  return { w, a, read, through, first };
}
function normal(fact: Extract<Contact, { kind: "solved" }>) {
  return fact.patches
    .flatMap((p) => p.points)
    .reduce((n, p) => n + p.normal, 0);
}

{
  const { w, a, first, through } = drop(box, { ...floor, sensor: true }, -10);
  const hit = first(56);
  if (hit.kind !== "overlap" || "patches" in hit || through(80).get(a)!.y >= -1)
    throw Error("sensor response");
  result(w.dispose());
}
{
  const { w, a, first, through } = drop(box, floor, -10);
  if (through(55).contacts.length) throw Error("premature report");
  const hit = first(56),
    hold = first(57);
  if (
    hit.kind !== "solved" ||
    !hit.began ||
    Math.abs(normal(hit) - 11.2) > 1e-4 ||
    hold.kind !== "solved" ||
    hold.began ||
    Math.abs(normal(hold) - 0.2) > 1e-5
  )
    throw Error("impact and support");
  const rest = through(114);
  if (!rest.get(a)!.sleeping || rest.contacts.length)
    throw Error("sleeping reaction");
  result(w.dispose());
}

// The contact skin can start a pair across a small positive gap with
// neither gravity nor an approach. There is no measured exchange.
{
  const { w, first } = drop({ ...box, y: 0.501 }, floor, 0);
  const near = first(1);
  if (near.kind !== "contact") throw Error("expected geometric contact");
  const point = near.patches[0]!.points[0]!;
  if (!(point.separation > 0) || "normal" in point)
    throw Error("invented impulse");
  result(w.dispose());
}

// Two geometric points survive, but just the second one bears load.
{
  const angle = -0.1;
  const { w, a, read, first } = drop(
    {
      ...box,
      angle,
      y: (Math.cos(angle) - Math.sin(angle)) / 2,
      motion: { kind: "dynamic", density: 1, vy: -2 },
      shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
    },
    floor,
    0,
  );
  const hit = first(1);
  if (hit.kind !== "solved") throw Error("missing reaction");
  const patch = hit.patches[0]!;
  if (
    patch.points.length !== 2 ||
    patch.solverPoints.length !== 1 ||
    patch.points[0]!.normal !== 0 ||
    !(patch.points[1]!.normal > 0) ||
    Math.abs(normal(hit) - (read().get(a)!.vy + 2)) > 1e-5
  )
    throw Error("mixed contact lists");
  result(w.dispose());
}

// The fork catches exceptions from some callbacks, and frees its raw
// event only after our callback returns. Exercise the actual drain.
{
  const { w, through, read, first } = drop(box, floor, -10);
  const previous = through(55);
  const prototype = R.TempContactForceEvent.prototype;
  const collider = prototype.collider1,
    release = prototype.free;
  let freed = 0;
  const error = Error("missed pair");
  prototype.collider1 = () => {
    throw error;
  };
  prototype.free = function () {
    freed++;
    release.call(this);
  };
  try {
    const failure = w.time.advance(1);
    if (
      failure.accepted ||
      failure.cause !== "provider refused" ||
      failure.error !== error ||
      read() !== previous ||
      w.time.tick.value !== 55 ||
      freed !== 1
    )
      throw Error("lost report or native resource");
  } finally {
    prototype.collider1 = collider;
    prototype.free = release;
  }
  const retry = first(56);
  if (
    retry.kind !== "solved" ||
    !retry.began ||
    Math.abs(normal(retry) - 11.2) > 1e-4
  )
    throw Error("wrong retry");
  result(w.dispose());
}
