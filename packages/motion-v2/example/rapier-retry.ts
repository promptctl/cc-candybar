import {
  accepted,
  current,
  createTimedWorld,
  type Location,
} from "@promptctl/candymotion";
import { boxes, loadRapier, type Scene } from "@promptctl/candymotion/rapier";
import {
  block,
  floor,
  supported,
  strike,
  copyStrike,
} from "./rapier-fixture.js";
import { step, ms } from "./drive.js";
import { result } from "./result.js";

const R = await loadRapier();
const free: Scene = {
  gravity: { x: 0, y: 0 },
  bodies: [
    { ...supported.bodies[0], motion: { kind: "dynamic", density: 1, vx: 3 } },
    supported.bodies[1],
  ],
};
function run(mode: "control" | "sample" | "prepared" | "stale") {
  const w = createTimedWorld(Symbol(), step);
  const actions: string[] = [];
  let steps = 0;
  const fail = Error(mode);
  class Instrumented extends R.World {
    override step() {
      super.step();
      steps++;
    }
    override createRigidBody(desc: InstanceType<typeof R.RigidBodyDesc>) {
      const body = super.createRigidBody(desc);
      const read = body.translation.bind(body);
      body.translation = () => {
        if (mode === "sample" && steps === 2) throw fail;
        return read();
      };
      return body;
    }
  }
  const [state] = result(
    w.edit((d) =>
      boxes(
        {
          receive: d.receive,
          admit<T, E = never>(allocate: () => Location<T, T | E>) {
            return d.admit<T, E>(() => {
              const actual = allocate();
              return {
                ...actual,
                prepare(next: T | E) {
                  actions.push("prepare");
                  const staged = actual.prepare(next);
                  return {
                    read: staged.read,
                    publish() {
                      actions.push("publish");
                      staged.publish();
                    },
                    discard() {
                      actions.push("discard");
                      staged.discard?.();
                    },
                  };
                },
              };
            });
          },
        },
        { ...R, World: Instrumented },
        free,
      ),
    ),
  );
  const { member } = result(w.read(state));
  const id = member(block)!;
  const selected = result(w.install({ id: Symbol(), initial: 1 }));
  const total = result(w.install({ id: Symbol(), initial: 0 }));
  const history: number[] = [];
  let attempted = false;
  result(
    w.edit((d) => {
      d.evolve(
        [total],
        {
          initial: 0,
          evolve(prior, x: number, interval) {
            history.push(prior);
            if (interval.end.value === 2 && !attempted) {
              attempted = true;
              if (mode === "prepared") throw fail;
              if (mode === "stale") result(w.set(selected, 2));
            }
            return {
              next: prior + 1,
              output: [x],
              needs: [],
              occurrences: [prior],
            };
          },
        },
        [0, 1],
        [current(state, (f) => f.get(id)!.x), accepted(selected)],
        (x, n) => x * n,
      );
    }),
  );
  const read = () => result(w.read(state)).get(id)!;
  read();
  result(w.calculate());
  if (steps || actions.length)
    throw Error("non-physical work stepped the solver");
  const first = w.time.elapse(ms(mode === "control" ? 10 : 25));
  if (
    first.accepted !== (mode === "control") ||
    first.completed !== 1 ||
    first.tick.value !== 1 ||
    read().x !== Math.fround(0.03) ||
    first.occurrences.length !== 1 ||
    first.occurrences[0]?.payload !== 0 ||
    result(w.read(state)).get(member(floor)!)?.x !== 0
  )
    throw Error("prefix " + mode);
  const late = mode === "prepared" || mode === "stale";
  if (
    actions.join() !==
    (late ? "prepare,publish,prepare,discard" : "prepare,publish")
  )
    throw Error("preparation " + mode + " " + actions);
  if (
    !first.accepted &&
    (w.time.backlog !== 1 ||
      w.time.remainder.decimal !== "5" ||
      (mode === "stale"
        ? first.cause !== "stale calculation"
        : first.cause !== "provider refused" || first.error !== fail))
  )
    throw Error("lost refusal " + mode);
  const retry = w.time.elapse(ms(mode === "control" ? 15 : 0));
  result(retry);
  if (
    retry.completed !== 1 ||
    retry.tick.value !== 2 ||
    retry.occurrences.length !== 1 ||
    retry.occurrences[0]?.payload !== 1 ||
    w.time.backlog !== 0 ||
    w.time.remainder.decimal !== "5" ||
    read().x !== Math.fround(0.06) ||
    result(w.read(total)) !== read().x * (mode === "stale" ? 2 : 1) ||
    history.join() !== (late ? "0,1,1" : "0,1") ||
    actions.slice(-2).join() !== "prepare,publish"
  )
    throw Error("retry " + mode);
  result(w.time.advance(1));
  const next = read();
  result(w.dispose());
  return next;
}
const control = run("control");
for (const mode of ["sample", "prepared", "stale"] as const)
  if (JSON.stringify(run(mode)) !== JSON.stringify(control))
    throw Error("diverged " + mode);

function landing(mode: "continuous" | "reject" | "impulse") {
  const w = createTimedWorld(Symbol(), step);
  let fail = false;
  class Instrumented extends R.World {
    override createRigidBody(desc: InstanceType<typeof R.RigidBodyDesc>) {
      const body = super.createRigidBody(desc);
      const apply = body.applyImpulse.bind(body);
      body.applyImpulse = (j, wake) => {
        apply(j, wake);
        if (mode === "impulse") throw Error("after impulse");
      };
      return body;
    }
  }
  const [state, owner] = result(
    w.edit((d) => boxes(d, { ...R, World: Instrumented }, supported)),
  );
  const id = result(w.read(state)).member(block)!;
  const read = () => result(w.read(state)).get(id)!;
  result(
    w.edit((d) => {
      const height = d.install({ id: Symbol(), initial: 0 });
      d.derive(
        height,
        (p: number) => {
          if (fail) throw Error("late");
          return p;
        },
        [0],
        [current(state, (f) => f.get(id)!.y)],
        (p) => p,
      );
    }),
  );
  result(w.time.advance(112));
  const held = read();
  if (mode === "reject") {
    fail = true;
    const refused = w.time.advance(1);
    if (refused.accepted || read() !== held || w.time.tick.value !== 112)
      throw Error("refused rest");
    fail = false;
  }
  result(w.time.advance(1));
  if (read().sleeping) throw Error("premature sleep");
  result(w.time.advance(1));
  const rest = read();
  if (!rest.sleeping || w.time.wake) throw Error("sleep");
  result(w.time.advance(360000));
  if (read() !== rest) throw Error("replaced sleeping pose");
  const before = w.revision;
  for (const invalid of [
    result(w.read(state)).member(floor)!,
    Symbol("unknown"),
  ]) {
    // @ts-expect-error An unbound name has no live body identity.
    const bad = strike(invalid, rest.x, rest.y);
    const rejected = w.edit((d) => d.submit(owner, "invalid", bad, copyStrike));
    if (
      rejected.accepted ||
      w.revision !== before ||
      w.time.wake ||
      read() !== rest
    )
      throw Error("poisoned inbox");
  }
  result(
    w.edit((d) =>
      d.submit(owner, "strike", strike(rest.id, rest.x, rest.y), copyStrike),
    ),
  );
  if (mode === "impulse") {
    const refused = w.time.advance(1);
    if (refused.accepted || refused.transfers.length || read() !== rest)
      throw Error("leaked impulse");
  }
  const acceptedHit = w.time.advance(1);
  result(acceptedHit);
  const after = read();
  if (
    acceptedHit.transfers.length !== 1 ||
    after.vy < 1.8 ||
    after.spin < 2 ||
    after.sleeping
  )
    throw Error("no strike");
  result(w.time.advance(12));
  const later = read();
  result(w.dispose());
  return JSON.stringify([rest, after, later]);
}
const reference = landing("continuous");
for (const mode of ["reject", "impulse"] as const)
  if (landing(mode) !== reference) throw Error("lost native history " + mode);

// Negative control on the same fork, settings and collision. Rewinding the
// visible state alone resets the native sleep counters.
function rewind(complete: boolean) {
  let native = new R.World(supported.gravity);
  native.timestep = step.value / 1000;
  const [box, platform] = supported.bodies;
  let body = native.createRigidBody(
    R.RigidBodyDesc.dynamic().setTranslation(box.x, box.y),
  );
  native.createCollider(
    R.ColliderDesc.cuboid(box.halfWidth, box.halfHeight).setDensity(
      box.motion.density,
    ),
    body,
  );
  native.createCollider(
    R.ColliderDesc.cuboid(platform.halfWidth, platform.halfHeight),
    native.createRigidBody(
      R.RigidBodyDesc.fixed().setTranslation(platform.x, platform.y),
    ),
  );
  try {
    for (let i = 0; i < 112; i++) native.step();
    const pose = () =>
      [
        body.translation(),
        body.linvel(),
        body.rotation(),
        body.angvel(),
      ] as const;
    const [x, v, r, s] = pose();
    const saved = native.takeSnapshot(),
      key = body.handle;
    native.step();
    if (complete) {
      native.free();
      native = R.World.restoreSnapshot(saved);
      body = native.getRigidBody(key);
    } else {
      body.setTranslation(x, true);
      body.setLinvel(v, true);
      body.setRotation(r, true);
      body.setAngvel(s, true);
    }
    if (JSON.stringify(pose()) !== JSON.stringify([x, v, r, s]))
      throw Error("wrong starting pose");
    for (let tick = 113; tick < 200; tick++) {
      native.step();
      if (body.isSleeping()) return tick;
    }
    throw Error("did not settle");
  } finally {
    native.free();
  }
}
if (rewind(true) !== 114 || rewind(false) !== 163)
  throw Error("sleep sensitivity");

// Reading a sender's last field can itself retire the integration. Resolve
// every field before entering the native step.
{
  const w = createTimedWorld(Symbol(), step);
  let changes = 0;
  class Tracked extends R.World {
    override set timestep(dt: number) {
      changes++;
      super.timestep = dt;
    }
    override get timestep() {
      return super.timestep;
    }
  }
  const [state, owner] = result(
    w.edit((d) => boxes(d, { ...R, World: Tracked }, supported)),
  );
  const first = result(w.read(state));
  const load = strike(first.member(block)!, 0, 2);
  let stop = false;
  result(
    w.edit((d) =>
      d.submit(owner, "closing", load, (item) => ({
        at: item.at,
        x: item.x,
        target: item.target,
        get y() {
          if (stop) result(w.dispose());
          return load.y;
        },
      })),
    ),
  );
  stop = true;
  const refused = w.time.advance(1);
  if (
    refused.accepted ||
    refused.cause !== "disposed world" ||
    refused.completed ||
    changes !== 0 ||
    first.get(first.member(block)!)?.y !== 2
  )
    throw Error("stale native call");
}

// The small residual lies on the fork's sleeping threshold. Accumulating
// the same blows in declaration order can change the eventual wake.
for (const impulses of [
  [100, -100, 0.2],
  [0.2, 100, -100],
  [-100, 0.2, 100],
]) {
  const w = createTimedWorld(Symbol(), step);
  const [state, owner] = result(
    w.edit((d) => boxes(d, R, { ...supported, gravity: { x: 0, y: 0 } })),
  );
  const id = result(w.read(state)).member(block)!;
  result(
    w.edit((d) => {
      const input = d.install({ id: Symbol(), initial: 1 });
      for (const j of impulses)
        d.contribute(
          owner,
          { source: String(j), decide: () => "once" },
          (n: number) => strike(id, -0.5, 2, n * j),
          [0],
          [accepted(input)],
          (n) => n,
          copyStrike,
        );
    }),
  );
  const first = w.time.advance(1);
  result(first);
  const hit = result(w.read(state)).get(id)!;
  if (
    first.transfers.length !== 3 ||
    hit.spin !== 0 ||
    hit.vy !== Math.fround(0.1)
  )
    throw Error("declaration order affected residual impulse");
  result(w.time.advance(100));
  if (
    result(w.read(state)).get(id)?.sleeping ||
    w.time.wake?.tick.value !== 102
  )
    throw Error("declaration order affected sleep");
  result(w.dispose());
}

// Keep the body's prior momentum out of the reduction. At 0.1 m/s even
// rounding from an exactly neutral pair can make the body go to sleep.
function volley(vx: number, blows: ReadonlyArray<readonly [number, number]>) {
  const w = createTimedWorld(Symbol(), step);
  const [state, owner] = result(
    w.edit((d) =>
      boxes(d, R, {
        gravity: free.gravity,
        bodies: [
          {
            ...supported.bodies[0],
            motion: { kind: "dynamic", density: 1, vx },
          },
        ],
      }),
    ),
  );
  const id = result(w.read(state)).member(block)!;
  result(
    w.edit((d) => {
      for (const [j, height] of blows)
        d.submit(
          owner,
          "push",
          { ...strike(id, -0.5, 2 + height, 0), x: { unit: "N s", value: j } },
          copyStrike,
        );
    }),
  );
  const hit = w.time.advance(1);
  result(hit);
  if (hit.transfers.length !== blows.length)
    throw Error("lost individual strike");
  const first = result(w.read(state)).get(id)!;
  result(w.time.advance(100));
  const last = result(w.read(state)).get(id)!;
  const wake = w.time.wake?.tick.value;
  result(w.dispose());
  return { first, last, wake };
}
const coast = volley(0.1, []);
// Rapier rounds the inverse inertia. Use the spin from its point
// impulse as the reference for an equivalent net moment.
const twist = volley(0.5, [[1, 0.5]]).first.spin;
if (twist >= 0) throw Error("expected clockwise rotation");
for (const sign of [1, -1]) {
  const neutral = volley(0.1, [
    [100 * sign, 0],
    [-100 * sign, 0],
  ]);
  if (
    neutral.first.vx !== coast.first.vx ||
    neutral.last.x !== coast.last.x ||
    neutral.wake !== 102
  )
    throw Error("neutral impulses changed motion");
  const residual = volley(0.5, [
    [1e8 * sign, 0.5],
    [1, 0.5],
    [-1e8 * sign, 0.5],
  ]);
  if (residual.first.vx !== 1 || residual.first.spin !== twist)
    throw Error("lost residual or prior momentum");
  const couple = volley(0, [
    [1, 0.5],
    [-1, -0.5],
  ]);
  if (couple.first.vx !== 0 || couple.first.spin !== 2 * twist)
    throw Error("lost pure couple");
}
