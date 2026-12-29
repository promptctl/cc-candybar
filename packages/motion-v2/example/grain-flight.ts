import {
  accepted,
  ballistic,
  createTimedWorld,
  flight,
  type Flight,
  type FlightLaw,
  type Launch,
  type GrainId,
} from "@promptctl/candymotion";
import { addressed, emission } from "./grain-rows.js";
import { ms } from "./drive.js";
import { result } from "./result.js";

export function constant(y: number, x = 0) {
  return ballistic({
    frame: "world",
    x: { unit: "m/s²", value: x },
    y: { unit: "m/s²", value: y },
  });
}
export function launch(
  number: number,
  xPerSecond: number,
  yPerSecond = 0,
): Launch {
  return {
    ...emission(number, 0),
    velocity: { frame: "world", xPerSecond, yPerSecond },
  };
}
const scope = Symbol("sparks");
function reading(frame: Flight<typeof scope>, id: GrainId<typeof scope>) {
  const { x, y } = frame.get(id)!,
    { xPerSecond, yPerSecond } = frame.velocity(id)!;
  return [x, y, xPerSecond, yPerSecond];
}
function trial(
  dt: number,
  layout: "packed" | "map",
  veto: boolean,
  only: boolean,
) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: dt });
  const [state] = result(
    w.edit((d) =>
      flight(
        d,
        scope,
        constant(-2),
        layout === "map" ? addressed() : undefined,
      ),
    ),
  );
  const read = () => result(w.read(state));
  const emitter = result(w.install({ id: Symbol(), initial: 3 }));
  const fast = launch(1, result(w.read(emitter)));
  result(
    w.set(state, {
      kind: "emit",
      grains: only ? [fast] : [launch(0, 1), fast],
    }),
  );
  const old = read(),
    a = old.member(0),
    b = old.member(1)!;
  result(w.withdraw(emitter));
  const history: number[][] = [];
  result(
    w.watch(
      [
        accepted(
          state,
          (f) => reading(f, b),
          (a, b) => a.every((v, i) => v === b[i]),
        ),
      ],
      (sample) => sample,
      (sample) => history.push(sample.result),
    ),
  );
  const expected = (tick: number, vx = 3) => {
    const t = (tick * dt) / 1000;
    return [vx * t, -t * t, vx, -2 * t];
  };
  if (veto) {
    let stopped: number[] | undefined;
    const barrier = result(
      w.connect(
        [
          {
            role: "grains",
            accepts(f: Flight<typeof scope>) {
              const p = reading(f, b);
              if (p[0] === expected(2)[0]) {
                stopped = p;
                return false;
              }
              return true;
            },
          },
        ] as const,
        { grains: state },
      ),
    );
    const declined = w.time.elapse(ms(2 * dt + 1));
    if (
      declined.accepted ||
      declined.completed !== 1 ||
      declined.transfers.length ||
      stopped?.join() !== expected(2).join() ||
      w.time.tick.value !== 1 ||
      w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "1" ||
      history.length !== 2 ||
      read().member(1) !== b ||
      reading(read(), b).join() !== expected(1).join()
    )
      throw Error("lost flight prefix");
    result(w.withdraw(barrier));
  } else result(w.time.advance(1));
  if (a) {
    if (reading(read(), a).join() !== expected(1, 1).join())
      throw Error("slower launch");
    if (!veto) {
      result(w.time.advance(1000 / dt - 1));
      if (reading(read(), a).join() !== expected(1000 / dt, 1).join())
        throw Error("slower landing");
    }
    result(w.set(state, { kind: "retire", id: a }));
    if (read().get(a) || read().velocity(a) || read().member(1) !== b)
      throw Error("retired the wrong member");
  }
  if (veto) {
    const paid = w.time.elapse(ms(0));
    result(paid);
    if (
      paid.completed !== 1 ||
      reading(read(), b).join() !== expected(2).join()
    )
      throw Error("missing retry");
    result(w.time.elapse(ms(dt - 1)));
  }
  if (only && !veto) {
    result(w.time.setRate(0.5));
    result(w.time.elapse(ms(dt * 2)));
    result(w.time.setRate(1));
  }
  if (w.time.tick.value < 1000 / dt)
    result(w.time.advance(1000 / dt - w.time.tick.value));
  result(w.dispose());
  if (reading(old, b).join() !== "0,0,3,0")
    throw Error("lost initial conditions");
  const actual = history.map((r) => r.join());
  const wanted = Array.from({ length: 1000 / dt + 1 }, (_, i) =>
    expected(i).join(),
  );
  if (actual.join("|") !== wanted.join("|"))
    throw Error("unexpected path " + actual.join("|"));
  return actual.join("|");
}

for (const dt of [250, 125]) {
  const alone = trial(dt, "packed", false, true);
  for (const layout of ["packed", "map"] as const)
    for (const refuse of [false, true])
      if (trial(dt, layout, refuse, false) !== alone)
        throw Error("peer changed flight");
}

function counted(ay: number) {
  let calls = 0;
  const rule = constant(ay);
  const law: FlightLaw = {
    ...rule,
    advance(...args) {
      calls++;
      rule.advance(...args);
    },
  };
  return { law, count: () => calls };
}
for (const count of [108, 216]) {
  const w = createTimedWorld(Symbol(), { unit: "simulation ms", value: 125 });
  const active = counted(-2),
    idle = counted(0);
  const [a] = result(w.edit((d) => flight(d, scope, active.law)));
  const [b] = result(w.edit((d) => flight(d, scope, idle.law)));
  result(w.time.advance(1));
  const seeds = Array.from({ length: count }, (_, i) => launch(i, 0));
  result(w.set(b, { kind: "emit", grains: seeds }));
  if (w.time.wake) throw Error("unforced rest");
  result(w.time.advance(360000));
  result(w.set(a, { kind: "emit", grains: seeds }));
  if (!w.time.wake) throw Error("gravity missed a launch from rest");
  result(w.time.advance(8));
  const f = result(w.read(a)),
    id = f.member(0)!;
  if (
    reading(f, id).join() !== "0,-1,0,-2" ||
    idle.count() ||
    active.count() !== 8 * count
  )
    throw Error("wrong grain advances");
  result(w.dispose());
}
