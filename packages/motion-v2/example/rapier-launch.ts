import {
  accepted,
  current,
  flight,
  captureLaunch,
  pointVelocity,
  worldPoint,
  type Flight,
  type Launch,
  type Receiving,
  type GrainId,
} from "@promptctl/candymotion";
import { type Pose } from "@promptctl/candymotion/rapier";
import { setup } from "./rapier-load.js";
import { constant, launch } from "./grain-seeds.js";
import { addressed } from "./grain-rows.js";
import { ms } from "./drive.js";
import { result } from "./result.js";

const scope = Symbol("sparks");
type Timed = Launch & { due: boolean };
function source<W extends symbol>(
  port: Receiving<W, Launch>,
): Receiving<W, Timed> {
  return port;
}
function close(
  actual: readonly number[],
  expected: readonly number[],
  tolerance = 1e-12,
) {
  if (
    actual.length !== expected.length ||
    !actual.every((value, i) => Math.abs(value - expected[i]!) < tolerance)
  )
    throw Error("expected " + expected + " got " + actual);
}
function sample(f: Flight<typeof scope>, id: GrainId<typeof scope>) {
  const p = f.get(id)!,
    v = f.velocity(id)!;
  return [p.x, p.y, v.xPerSecond, v.yPerSecond];
}

function fire(
  turned: boolean,
  changedRate: boolean,
  keyed: boolean,
  veto: boolean,
  armAt = 3,
) {
  const { w, state, id, pose } = setup(
    [
      {
        id: Symbol("emitter"),
        shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
        motion: { kind: "dynamic", density: 1, vx: 2, spin: 3 },
        x: turned ? 5 : 0,
        y: turned ? -3 : 0,
        angle: turned ? Math.PI / 2 : 0,
      },
    ],
    100,
  );
  const mark = { frame: { local: id }, x: 0.25, y: 0 };
  const [cloud, port] = result(
    w.edit((d) =>
      flight(d, scope, constant(-2), keyed ? addressed() : undefined),
    ),
  );
  result(w.set(cloud, { kind: "emit", grains: [launch(1, 1)] }));
  const read = () => result(w.read(cloud));
  const old = read().member(1)!;
  const [gate, sender] = result(
    w.edit((d) => {
      const armed = d.install<boolean>({ id: Symbol("clock"), initial: false });
      d.at({ unit: "simulation tick", value: armAt }, "arm", armed, () => true);
      const send = d.contribute(
        source(port),
        { source: "spark", decide: (a) => (a.due ? "once" : "wait") },
        ({ p, due }: { p: Pose; due: boolean }) => {
          const velocity = pointVelocity(p, mark);
          return {
            number: 0,
            due,
            at: worldPoint(p, mark),
            velocity: { ...velocity, xPerSecond: velocity.xPerSecond + 1 },
          };
        },
        ["arm", "pose"],
        {
          arm: accepted(armed),
          pose: current(state, (f) => f.get(id), Object.is),
        },
        (ready, p, interval) => ({
          p: p!,
          due: ready && interval.end.value === 4,
        }),
        (a) => ({ ...captureLaunch(a), due: a.due }),
      );
      return [armed, send] as const;
    }),
  );
  if (changedRate) result(w.time.setRate(0.5));
  const first = changedRate ? w.time.elapse(ms(600)) : w.time.advance(3);
  result(first);
  const before = read(),
    previous = pose();
  if (first.transfers.length || before.member(0) || first.tick.value !== 3)
    throw Error("early start");
  close(sample(before, old), [0.3, -0.09, 1, -0.6]);
  if (!turned)
    close(
      [
        previous.x + Math.cos(previous.angle) / 4,
        previous.y + Math.sin(previous.angle) / 4,
      ],
      [0.755732, 0.19557],
      1e-6,
    );
  if (changedRate) result(w.time.setRate(1));
  if (veto) {
    let refused: GrainId<typeof scope> | undefined;
    const guard = result(
      w.connect(
        [
          {
            role: "capacity",
            accepts(f: Flight<typeof scope>) {
              refused = f.member(0);
              return !refused;
            },
          },
        ] as const,
        { capacity: cloud },
      ),
    );
    const revision = w.revision;
    const failed = w.time.elapse(ms(110));
    if (
      failed.accepted ||
      !refused ||
      failed.transfers.length ||
      w.revision !== revision ||
      w.time.tick.value !== 3 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "10" ||
      pose() !== previous ||
      read() !== before ||
      read().get(refused)
    )
      throw Error("leaked proposed launch");
    result(w.withdraw(guard));
  }
  const revision = w.revision;
  const birth = veto
    ? w.time.elapse(ms(0))
    : changedRate
      ? w.time.elapse(ms(110))
      : w.time.advance(1);
  result(birth);
  const frame = read(),
    newborn = frame.member(0);
  close(sample(frame, old), [0.4, -0.16, 1, -0.8]);
  if (armAt === 4) {
    if (birth.transfers.length || newborn || !result(w.read(gate)))
      throw Error("late alarm acted early");
    result(w.dispose());
    return;
  }
  const [receipt] = birth.transfers;
  if (
    birth.completed !== 1 ||
    birth.tick.value !== 4 ||
    !newborn ||
    birth.transfers.length !== 1 ||
    receipt?.kind !== "contribution" ||
    receipt.to !== port ||
    receipt.origin.kind !== "computed" ||
    receipt.origin.owner !== sender ||
    receipt.interval.start.value !== 3 ||
    receipt.interval.end.value !== 4 ||
    receipt.revision !== w.revision ||
    w.revision !== revision + 1
  )
    throw Error("launch was not simultaneous");
  const p = pose(),
    dx = Math.cos(p.angle) / 4,
    dy = Math.sin(p.angle) / 4;
  const x = p.x + dx,
    y = p.y + dy,
    vx = 3 - 3 * dy,
    vy = 3 * dx;
  const now = sample(frame, newborn);
  close(now, [x, y, vx, vy], 1e-6);
  close(
    now,
    turned
      ? [5.567197, -2.908888, 2.726665, -0.698418]
      : [0.891112, 0.232806, 2.301582, 0.273335],
    2e-6,
  );
  const amount = receipt.amount as Launch;
  close(now, [
    amount.at.x,
    amount.at.y,
    amount.velocity.xPerSecond,
    amount.velocity.yPerSecond,
  ]);
  result(
    w.edit((d) => {
      d.withdraw(sender);
      d.withdraw(gate);
      d.set(state, { kind: "remove", id });
      return [] as const;
    }),
  );
  const next = veto || changedRate ? w.time.elapse(ms(90)) : w.time.advance(1);
  result(next);
  if (
    next.tick.value !== 5 ||
    next.transfers.length ||
    pose() ||
    before.member(0) ||
    read().member(0) !== newborn
  )
    throw Error("birth lifetime");
  const following = read();
  close(sample(following, old), [0.5, -0.25, 1, -1]);
  close(
    sample(following, newborn),
    [x + 0.1 * vx, y + 0.1 * vy - 0.01, vx, vy - 0.2],
    1e-6,
  );
  result(w.dispose());
  return [before, frame, following]
    .map((f) => [...sample(f, old), ...(f.member(0) ? sample(f, newborn) : [])])
    .join("|");
}

for (const turned of [false, true]) {
  const expected = fire(turned, false, false, false);
  for (const keyed of [false, true])
    for (const retry of [false, true])
      if (fire(turned, true, keyed, retry) !== expected)
        throw Error("different accepted launch history");
}
fire(false, false, false, false, 4);
