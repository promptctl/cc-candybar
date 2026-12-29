import { pointVelocity } from "@promptctl/candymotion";
import { type Body, type BodyId } from "@promptctl/candymotion/rapier";
import { copy, expect, impulse, R, setup } from "./rapier-load.js";
import { corners } from "./rapier-mount.js";
import { result } from "./result.js";

const local = (id: BodyId, x: number) => ({ frame: { local: id }, x, y: 0 });

for (const kind of ["fasten", "pin"] as const) {
  let creating = true;
  const fork = {
    ...R,
    get JointData() {
      if (!creating) throw Error("joint construction requested during release");
      return R.JointData;
    },
  };
  const { world, read, a, b, link, hit, release } = corners(fork, 10, 0, kind);
  creating = false;
  result(hit());
  result(world.time.advance(10));
  const prior = read(),
    tick = world.time.tick.value,
    revision = world.revision;
  const mark = local(b, 0.375);
  const speed = pointVelocity(prior.get(b)!, mark);
  const evidence: number[][] = [];
  const recorder = result(
    world.trace([], (e) =>
      evidence.push([
        e.evaluated.length,
        e.transfers.length,
        e.occurrences.length,
      ]),
    ),
  );
  result(release());
  recorder.unsubscribe();
  const free = read(),
    current = pointVelocity(free.get(b)!, mark);
  if (
    tick !== 10 ||
    world.time.tick.value !== tick ||
    world.revision !== revision + 1 ||
    recorder.failure ||
    evidence.length !== 1 ||
    evidence[0]!.some(Boolean) ||
    prior.connection(link.key) !== link ||
    free.connection(link.key) ||
    free.member !== prior.member ||
    free.get(a) !== prior.get(a) ||
    free.get(b) !== prior.get(b) ||
    !prior.get(b)!.spin ||
    current.xPerSecond !== speed.xPerSecond ||
    current.yPerSecond !== speed.yPerSecond
  )
    throw Error("release changed motion or stepped time");
  result(world.time.advance(1));
  for (const id of [a, b]) {
    const body = free.get(id)!,
      next = read().get(id)!;
    expect(next.x, body.x + body.vx * 0.01);
    expect(next.y, body.y + body.vy * 0.01);
    expect(next.spin, body.spin);
  }
  result(world.dispose());
}

// The rear plate catches the slowing carriage. A release must restore
// their ordinary contact response even with a load waiting for the plate.
function square(x: number): Body {
  return {
    id: Symbol(),
    x,
    y: 0,
    motion: { kind: "dynamic", density: 1, vx: 1 },
    shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  };
}
for (const pending of [false, true]) {
  const front = square(1),
    rear = square(-1);
  const { w, state, port, read, id } = setup([front, rear]);
  const plate = read().member(rear.id)!;
  const key = Symbol();
  result(
    w.set(state, {
      kind: "fasten",
      key,
      a: local(id, -1),
      b: local(plate, 1),
      angle: 0,
      contacts: false,
    }),
  );
  function kick(body: BodyId, amount: number) {
    result(
      w.edit((d) =>
        d.submit(port, "strike", impulse(body, local(body, 0), amount), copy),
      ),
    );
  }
  // The +6 N s load along the line of centres moves 2 kg from 1 to 4 m/s.
  kick(id, 6);
  result(w.time.advance(3));
  if (pending) kick(plate, 1);
  result(w.set(state, { kind: "release", id: read().connection(key)!.id }));
  for (const live of [id, plate]) expect(read().get(live)!.vx, 4);
  kick(id, -2);
  const applied = w.time.advance(1);
  result(applied);
  if (applied.transfers.length !== 1 + Number(pending))
    throw Error("wrong number of kicks");
  expect(read().get(id)!.vx, 2);
  expect(read().get(plate)!.vx, pending ? 5 : 4);
  const collision = w.time.advance(60);
  result(collision);
  if (
    !collision.occurrences.length ||
    !(read().get(id)!.vx > 2.9 && read().get(plate)!.vx < 3.6)
  )
    throw Error("released plate failed to hit the carriage");
  result(w.dispose());
}
