import {
  accepted,
  ballistic,
  createTimedWorld,
  current,
  emitter,
  flight,
  worldPoint,
  whole,
  type Flight,
  type Point,
  type Spray,
} from "@promptctl/candymotion";
import {
  assemblyWithReception,
  bodyPointVelocity,
  boxes,
  captureReception,
  mountedEmitter,
  reception,
  type BodyId,
  type InertialBox,
  type Pose,
} from "@promptctl/candymotion/rapier";
import { R, setup } from "./rapier-load.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
function close(
  actual: readonly number[],
  expected: readonly number[],
  tolerance = 1e-8,
) {
  check(
    actual.length === expected.length &&
      actual.every((v, i) => Math.abs(v - expected[i]!) < tolerance),
    `expected ${expected}; got ${actual}`,
  );
}
const rate = (value: number) => ({ unit: "1/s" as const, value });
const local: Spray<"local"> = {
  aim: "local",
  speed: { unit: "m/s", value: 3 },
  direction: [1, 0],
  halfAngle: { unit: "rad", value: 0 },
};
const world: Spray<"world"> = { ...local, aim: "world" };
const zero = { unit: "m/s²", value: 0 } as const;

function sample<P extends symbol>(frame: Flight<P>, number: number) {
  const id = frame.member(number);
  check(id, `missing ${number}`);
  const at = frame.get(id)!,
    v = frame.velocity(id)!;
  return [at.x, at.y, v.xPerSecond, v.yPerSecond];
}
function expected(
  pose: Pose,
  mark: Point<{ readonly local: BodyId }>,
  aim: "world" | "local",
) {
  const at = worldPoint(pose, mark),
    carried = bodyPointVelocity(pose, mark);
  const x = aim === "world" ? 3 : 3 * Math.cos(pose.angle);
  const y = aim === "world" ? 0 : 3 * Math.sin(pose.angle);
  return [at.x, at.y, carried.xPerSecond + x, carried.yPerSecond + y];
}

const rotating = {
  id: Symbol("nozzle"),
  x: 3,
  y: 2,
  angle: Math.PI / 2,
  sensor: true,
  shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
  motion: { kind: "dynamic", density: 1, vx: 2, spin: 4 },
} as const;

// A mount and a fixed point share the bound producer's limit and receipt.
{
  const fixed = { ...rotating, motion: { kind: "fixed" } } as const;
  const { w, state, id } = setup([fixed], 100);
  const pair = result(
    w.edit((d) =>
      flight(d, Symbol(), ballistic({ frame: "world", x: zero, y: zero })),
    ),
  );
  const source = result(emitter(w, pair, { lifetime: "manual", limit: 3 }));
  const mount = result(mountedEmitter(w, { ...source.grains }, state, id));
  const mark = { frame: { local: id }, x: 0, y: 0 };
  result(source.emit({ frame: "world", x: 0, y: 0 }, 2));
  result(mount.spray(mark, 4, local));
  result(w.time.advance(1));
  const first = result(source.read());
  check(
    first.live === 3 && first.served === 3n && first.unserved === 3n,
    "shared mounted budget",
  );
  const stream = result(mount.sprayStream(mark, rate(20), local));
  result(w.time.advance(1));
  const full = result(source.read());
  check(
    full.live === 3 && full.served === 3n && full.unserved === 5n,
    "mounted stream misses without debt",
  );
  result(stream.stop());
  const frame = result(w.read(pair[0]));
  result(w.set(pair[0], { kind: "retire", id: frame.member(0)! }));
  result(w.time.advance(5));
  const stopped = result(source.read());
  check(
    stopped.live === 2 && stopped.served === 3n && stopped.unserved === 5n,
    "stopped stream leaves survivors",
  );
  result(w.dispose());
}

// A producer belongs to its original flight even when its descriptor is spread.
{
  const fixed = { ...rotating, motion: { kind: "fixed" } } as const;
  const { w, state, id } = setup([fixed], 100);
  const make = () =>
    result(
      w.edit((d) =>
        flight(d, Symbol(), ballistic({ frame: "world", x: zero, y: zero })),
      ),
    );
  const a = result(emitter(w, make(), { lifetime: "manual" }));
  const b = result(
    emitter(w, make(), { lifetime: { unit: "simulation ms", value: 200 } }),
  );
  const mark = { frame: { local: id }, x: 0, y: 0 };
  const transplanted = {
    ...a.grains,
    state: b.grains.state,
    launches: b.grains.launches,
  };
  check(
    !mountedEmitter(w, transplanted, state, id).accepted,
    "reject a foreign source",
  );
  const mount = result(mountedEmitter(w, { ...b.grains }, state, id));
  const plain = result(
    mountedEmitter(
      w,
      { state: b.grains.state, launches: b.grains.launches },
      state,
      id,
    ),
  );
  result(b.emit({ frame: "world", x: 0, y: 0 }, 1));
  result(mount.spray(mark, 1, local));
  result(plain.spray(mark, 1, local));
  result(w.time.advance(1));
  const read = () => result(w.read(b.grains.state));
  const ids = [0, 1, 2].map((n) => read().member(n)!);
  check(ids.every(Boolean), "three births");
  result(w.time.advance(2));
  check(
    !read().get(ids[0]!) && !read().get(ids[1]!) && read().get(ids[2]!),
    "fixed and mounted share the bound lifetime",
  );
  result(w.time.advance(8));
  check(!read().get(ids[2]!), "a two-field binding uses the default lifetime");
  result(w.dispose());
}

// A fresh copy of a pose is not a reason to run a stream sender. The next
// pulse still reads the latest pose, and the live identity controls retirement.
for (const hz of [0, 0.1]) {
  const fixed = { ...rotating, motion: { kind: "fixed" } } as const;
  const { w, id, pose } = setup([fixed], 10);
  const initial = pose();
  const frame = (label: number, copy: boolean) =>
    Object.freeze({
      label,
      get: (body: symbol) =>
        body === id
          ? copy
            ? Object.freeze({ ...initial })
            : initial
          : undefined,
    });
  const [config, state] = result(
    w.edit((d) => {
      const config = d.install(
        { id: Symbol("pose input"), initial: frame(0, false) },
        (v) => v,
      );
      const state = d.install(
        { id: Symbol("pose view"), initial: frame(0, false) },
        (v) => v,
      );
      d.derive(
        whole(state, Object.is),
        (v: ReturnType<typeof frame>) => v,
        [0],
        [accepted(config, (v) => v, Object.is)],
        (v) => v,
      );
      return [config, state] as const;
    }),
  );
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(
            d,
            Symbol("pose view"),
            ballistic({ frame: "world", x: zero, y: zero }),
          ),
        ),
      ),
    ),
  );
  const beforeBinding = w.revision;
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  check(w.revision === beforeBinding, "binding published an edit");
  const stream = result(
    nozzle.sprayStream({ frame: { local: id }, x: 0.5, y: 0 }, rate(hz), local),
  );
  result(w.time.advance(1));
  const due = w.time.wake?.tick.value;
  result(w.set(config, frame(1, false)));
  result(w.time.advance(1));
  check(w.time.wake?.tick.value === due, "unrelated label changed wake");
  result(w.set(config, frame(2, true)));
  result(w.time.advance(1));
  check(w.time.wake?.tick.value === due, "pose copy changed wake");
  result(stream.stop());
  result(w.dispose());
}

// Comparing current inputs can sample the provider repeatedly. Only an
// actual launch may inspect the motion fields of the returned pose.
for (const hz of [0, 0.1, 25]) {
  const { w, state, id, pose } = setup([rotating], 10);
  let angles = 0,
    spins = 0,
    unavailable = false;
  function frame(p: Pose<BodyId> | undefined) {
    const sample = p && {
      ...p,
      get angle() {
        angles++;
        if (unavailable) throw Error("pose unavailable");
        return p.angle;
      },
      get spin() {
        spins++;
        return p.spin;
      },
    };
    return { get: (body: symbol) => (body === id ? sample : undefined) };
  }
  const initial = frame(pose());
  const view = result(
    w.install({ id: Symbol("counted pose"), initial }, (v) => v),
  );
  result(
    w.edit((d) => {
      d.derive(
        whole(view, Object.is),
        (p: Pose<BodyId> | undefined) => frame(p),
        [0],
        [current(state, (f) => f.get(id), Object.is)],
        (v) => v,
      );
    }),
  );
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(
            d,
            Symbol("counted spray"),
            ballistic({ frame: "world", x: zero, y: zero }),
          ),
        ),
      ),
      { lifetime: "manual" },
    ),
  );
  const nozzle = result(mountedEmitter(w, sparks.grains, view, id));
  const stream = result(
    nozzle.sprayStream({ frame: { local: id }, x: 0, y: 0 }, rate(hz), local),
  );
  result(w.time.advance(1));
  angles = spins = 0;
  result(w.time.advance(100));
  const births = hz === 25 ? 25 : 0;
  check(
    angles === births && spins === births,
    `pose reads at ${hz}/s: ${angles},${spins}`,
  );
  check(
    !!result(w.read(sparks.grains.state)).member(births - 1) === !!births,
    "counted births",
  );
  if (hz === 25) {
    unavailable = true;
    result(w.time.advance(2));
    check(w.time.tick.value === 103, "pose inspected before pulse");
    const refused = w.time.elapse({ unit: "host ms", value: 10 });
    check(
      !refused.accepted && w.time.tick.value === 103 && w.time.backlog === 1,
      "due pose failure",
    );
    unavailable = false;
    result(w.time.elapse({ unit: "host ms", value: 0 }));
    check(
      Number(w.time.tick.value) === 104 &&
        !!result(w.read(sparks.grains.state)).member(25),
      "pose retry",
    );
  }
  result(stream.stop());
  result(w.dispose());
}

// Binding is read only and provider failures cannot escape or succeed against
// a world changed by the provider itself.
for (const mode of ["throw", "change", "dispose"] as const) {
  const fixed = { ...rotating, motion: { kind: "fixed" } } as const;
  const { w, id, pose } = setup([fixed], 10);
  const original = pose(),
    error = Error("frame unavailable");
  const counter = result(w.install({ id: Symbol("counter"), initial: 0 }));
  const state = result(
    w.install(
      {
        id: Symbol("fallible pose"),
        initial: {
          get(body: symbol) {
            if (mode === "throw") throw error;
            if (mode === "change") result(w.set(counter, 1));
            if (mode === "dispose") result(w.dispose());
            return body === id ? original : undefined;
          },
        },
      },
      (v) => v,
    ),
  );
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(
            d,
            Symbol("fallible"),
            ballistic({ frame: "world", x: zero, y: zero }),
          ),
        ),
      ),
    ),
  );
  const revision = w.revision;
  const outcome = mountedEmitter(w, sparks.grains, state, id);
  check(!outcome.accepted, `accepted ${mode} provider`);
  if (mode === "throw") {
    check(
      outcome.cause === "provider refused" &&
        outcome.error === error &&
        w.revision === revision,
      "lost provider error",
    );
    const bad = {
      get state(): typeof sparks.grains.state {
        throw error;
      },
      launches: sparks.grains.launches,
    };
    const refused = mountedEmitter(w, bad, state, id);
    check(
      !refused.accepted &&
        refused.cause === "provider refused" &&
        refused.error === error,
      "lost pair error",
    );
  } else if (mode === "change") {
    check(
      outcome.cause === "provider refused" && w.revision === revision + 1,
      "stale provider",
    );
  } else check(outcome.cause === "disposed world", "disposed provider");
  if (mode !== "dispose") result(w.dispose());
}

// A get-only provider must return the requested body's usable motion at both
// binding and request time. A bad reading must never queue work in the world.
{
  const fixed = { ...rotating, motion: { kind: "fixed" } } as const;
  const { w, id, pose } = setup([fixed], 10);
  const original = pose();
  const frame = (value: unknown) => ({
    get: (body: symbol) =>
      body === id ? (value as typeof original) : undefined,
  });
  const [config, state] = result(
    w.edit((d) => {
      const config = d.install(
        { id: Symbol("changeable pose input"), initial: frame(original) },
        (v) => v,
      );
      const state = d.install(
        { id: Symbol("changeable pose view"), initial: frame(original) },
        (v) => v,
      );
      d.derive(
        whole(state, Object.is),
        (v: ReturnType<typeof frame>) => v,
        [0],
        [accepted(config, (v) => v, Object.is)],
        (v) => v,
      );
      return [config, state] as const;
    }),
  );
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(
            d,
            Symbol("mount admission"),
            ballistic({ frame: "world", x: zero, y: zero }),
          ),
        ),
      ),
    ),
  );
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  const mark = { frame: { local: id }, x: 0, y: 0 };
  const other = Symbol("other body");
  const invalid = [
    { ...original, id: other },
    { frame: "world", x: 0, y: 0 },
    { id, x: 0, y: 0 },
    { ...original, angle: undefined },
    { ...original, x: Infinity },
    { ...original, vy: undefined },
    { ...original, spin: NaN },
    { ...original, mass: { centre: { frame: { local: other }, x: 0, y: 0 } } },
    { ...original, mass: { centre: { frame: { local: id }, x: NaN, y: 0 } } },
    { ...original, mass: { centre: { frame: "world", x: 0, y: 0 } } },
  ];
  for (const [index, value] of invalid.entries()) {
    result(w.set(config, frame(value)));
    result(w.time.advance(1));
    const revision = w.revision;
    check(
      !mountedEmitter(w, sparks.grains, state, id).accepted,
      `invalid mount pose ${index}`,
    );
    check(!nozzle.spray(mark, 1, local).accepted, "invalid burst pose");
    check(
      !nozzle.sprayStream(mark, rate(10), local).accepted,
      "invalid stream pose",
    );
    check(w.revision === revision, "invalid pose published work");
    result(w.time.advance(1));
    check(
      !result(w.read(sparks.grains.state)).member(0),
      "invalid pose launched",
    );
  }
  const usable = {
    ...original,
    x: 7,
    mass: {
      centre: { frame: { local: id }, x: 0, y: 0 },
      get mass(): number {
        throw Error("unused mass");
      },
      get inertia(): number {
        throw Error("unused inertia");
      },
    },
    get sleeping(): boolean {
      throw Error("unused sleeping");
    },
  };
  result(w.set(config, frame(usable)));
  result(w.time.advance(1));
  result(nozzle.spray(mark, 1, local));
  result(w.time.advance(1));
  close(sample(result(w.read(sparks.grains.state)), 0).slice(0, 2), [
    7,
    original.y,
  ]);
  result(w.dispose());
}

// The simpler boxes provider supplies poses without assembly capabilities.
{
  const w = createTimedWorld(Symbol("box nozzle"), {
    unit: "simulation ms",
    value: 100,
  });
  const name = Symbol("label");
  const [state] = result(
    w.edit((d) =>
      boxes(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [
          {
            id: name,
            x: 1,
            y: 0,
            halfWidth: 0.5,
            halfHeight: 0.5,
            motion: { kind: "dynamic", density: 1, vx: 2 },
          },
        ],
      }),
    ),
  );
  const id = result(w.read(state)).member(name)!;
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(
            d,
            Symbol("box spray"),
            ballistic({ frame: "world", x: zero, y: zero }),
          ),
        ),
      ),
    ),
  );
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  result(nozzle.spray({ frame: { local: id }, x: 0.5, y: 0 }, 1, local));
  result(w.time.advance(1));
  close(sample(result(w.read(sparks.grains.state)), 0), [1.7, 0, 5, 0], 1e-6);
  result(w.dispose());
}

// The synthetic control isolates the displaced centre and the two aim frames.
{
  const id = Symbol("synthetic body") as BodyId;
  const mark = { frame: { local: id }, x: 0.5, y: 0 };
  const p: Pose = {
    id,
    x: 3,
    y: 2,
    angle: Math.PI / 2,
    vx: 2,
    vy: 0,
    spin: 4,
    sleeping: false,
    mass: {
      mass: 1,
      inertia: 1,
      centre: { frame: { local: id }, x: 0.25, y: -0.125 },
    },
  };
  close(expected(p, mark, "local"), [3, 2.5, 1, 2.5]);
  close(expected(p, mark, "world"), [3, 2.5, 4, -0.5]);
}

// A veto preserves both the solved pose and the pending request. Retry samples
// the accepted native pose at the end, including its displaced mass centre.
for (const aim of ["local", "world"] as const) {
  const { w, state, id, pose } = setup([rotating], 100);
  const scope = Symbol("spray");
  const population = result(
    w.edit((d) =>
      flight(d, scope, ballistic({ frame: "world", x: zero, y: zero })),
    ),
  );
  const sparks = result(emitter(w, population));
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  const mark = { frame: { local: id }, x: 0.5, y: 0 };
  const initial = pose();
  const authored = { ...mark, frame: { local: id } };
  result(nozzle.spray(authored, 2, aim === "local" ? local : world));
  authored.x = 99;
  let refused = false;
  const guard = result(
    w.connect(
      [
        {
          role: "hold",
          accepts(frame: Flight<typeof scope>) {
            if (frame.member(0)) {
              refused = true;
              return false;
            }
            return true;
          },
        },
      ] as const,
      { hold: sparks.grains.state },
    ),
  );
  const attempt = w.time.elapse({ unit: "host ms", value: 100 });
  check(
    !attempt.accepted &&
      refused &&
      w.time.tick.value === 0 &&
      w.time.backlog === 1 &&
      pose() === initial,
    "refused solve",
  );
  result(w.withdraw(guard));
  result(w.time.elapse({ unit: "host ms", value: 0 }));
  const solved = pose(),
    born = result(w.read(sparks.grains.state));
  close(sample(born, 0), expected(solved, mark, aim));
  close(sample(born, 1), expected(solved, mark, aim));
  check(
    Math.hypot(
      sample(born, 0)[0]! - expected(initial, mark, aim)[0]!,
      sample(born, 0)[1]! - expected(initial, mark, aim)[1]!,
    ) > 0.01,
    "use solved placement",
  );
  const before = sample(born, 0);
  result(w.set(state, { kind: "remove", id }));
  result(w.time.advance(1));
  const after = sample(result(w.read(sparks.grains.state)), 0);
  close(after, [
    before[0]! + 0.1 * before[2]!,
    before[1]! + 0.1 * before[3]!,
    before[2]!,
    before[3]!,
  ]);
  result(w.dispose());
}

// A translating label adds its velocity even when the mark is at its centre.
{
  const label = {
    ...rotating,
    angle: 0,
    motion: { kind: "dynamic", density: 1, vx: 2 },
  } as const;
  const { w, state, id, pose } = setup([label], 100);
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(
            d,
            Symbol("label"),
            ballistic({ frame: "world", x: zero, y: zero }),
          ),
        ),
      ),
    ),
  );
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  const mark = { frame: { local: id }, x: 0, y: 0 };
  result(nozzle.spray(mark, 1, local));
  result(w.time.advance(1));
  close(
    sample(result(w.read(sparks.grains.state)), 0),
    expected(pose(), mark, "local"),
  );
  close(sample(result(w.read(sparks.grains.state)), 0).slice(2), [5, 0], 1e-6);
  result(w.dispose());
}

// Sparse pulses must not repeat when the nozzle moves during a quiet interval.
// A replacement with the same authored name cannot revive the old mount.
for (const replaceBeforeBirth of [false, true]) {
  const { w, state, id, read, pose } = setup([rotating], 100);
  const scope = Symbol("stream");
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(d, scope, ballistic({ frame: "world", x: zero, y: zero })),
        ),
      ),
    ),
  );
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  const mark = { frame: { local: id }, x: 0.5, y: 0 };
  const stream = result(nozzle.sprayStream(mark, rate(2), local));
  const replace = () =>
    result(
      w.set(state, {
        kind: "replace",
        id,
        body: {
          ...rotating,
          motion: { kind: "fixed" },
        },
      }),
    );
  result(w.time.advance(4));
  check(!result(w.read(sparks.grains.state)).member(0), "no early pulse");
  if (replaceBeforeBirth) {
    replace();
    check(read().member(rotating.id) !== id && !read().get(id), "new identity");
    result(w.time.advance(1));
    check(
      !result(w.read(sparks.grains.state)).member(0),
      "retired source cannot launch",
    );
    check(!stream.setRate(rate(4)).accepted, "retired stream cannot restart");
    check(w.time.wake === undefined, "retired source leaves no scheduled wake");
  } else {
    result(w.time.advance(1));
    close(
      sample(result(w.read(sparks.grains.state)), 0),
      expected(pose(), mark, "local"),
    );
    result(w.time.advance(4));
    check(
      !result(w.read(sparks.grains.state)).member(1),
      "moving pose replayed a pulse",
    );
    result(w.time.advance(1));
    close(
      sample(result(w.read(sparks.grains.state)), 1),
      expected(pose(), mark, "local"),
    );
    result(stream.stop());
    result(w.time.advance(5));
    check(
      !result(w.read(sparks.grains.state)).member(2),
      "stopped stream launched",
    );
  }
  result(w.dispose());
}

// Removing or replacing the source before publication must finish the burst,
// even when the replacement reuses the same authored name.
for (const replace of [false, true]) {
  const fixed = { ...rotating, motion: { kind: "fixed" } } as const;
  const { w, state, id } = setup([fixed], 100);
  const scope = Symbol("cancelled burst");
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(d, scope, ballistic({ frame: "world", x: zero, y: zero })),
        ),
      ),
    ),
  );
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  const baseline = result(w.inspect());
  const pending = result(
    nozzle.spray({ frame: { local: id }, x: 0.5, y: 0 }, 3, local),
  );
  check(pending, "missing pending burst");
  result(
    w.set(
      state,
      replace ? { kind: "replace", id, body: fixed } : { kind: "remove", id },
    ),
  );
  const accepted = w.time.advance(1);
  result(accepted);
  check(
    !accepted.transfers.some((entry) => entry.source === "Mounted grain burst"),
    "cancelled burst reported a transfer",
  );
  const retired = result(w.inspect());
  check(
    !result(w.read(sparks.grains.state)).member(0),
    "retired body launched",
  );
  check(
    retired.members.length === baseline.members.length &&
      retired.work.length === baseline.work.length,
    "retired burst leaked its owner",
  );
  check(!w.withdraw(pending).accepted, "retired burst remained active");
  result(w.time.advance(100));
  check(
    result(w.inspect()).work.length === baseline.work.length,
    "retired burst returned",
  );
  result(w.dispose());
}

// A capability getter can change or even remove the body on its second read.
// Validate and use the same captured flight for both kinds of launch.
for (const stream of [false, true]) {
  const fixed = { ...rotating, motion: { kind: "fixed" } } as const;
  const { w, state, id } = setup([fixed], 100);
  const make = (scope: symbol) =>
    result(
      w.edit((d) =>
        flight(d, scope, ballistic({ frame: "world", x: zero, y: zero })),
      ),
    );
  const a = result(emitter(w, make(Symbol("A"))));
  const b = result(emitter(w, make(Symbol("B"))));
  let reads = 0;
  const grains = {
    state: a.grains.state,
    get launches() {
      if (++reads > 1) {
        result(w.set(state, { kind: "remove", id }));
        throw Error("read a capability twice");
      }
      return a.grains.launches;
    },
  };
  const nozzle = result(mountedEmitter(w, grains, state, id));
  check(
    !mountedEmitter(w, null as unknown as typeof grains, state, id).accepted,
    "null flight pair",
  );
  const mark = { frame: { local: id }, x: 0, y: 0 };
  if (stream) result(nozzle.sprayStream(mark, rate(10), local));
  else result(nozzle.spray(mark, 1, local));
  result(w.time.advance(1));
  check(
    reads === 1 &&
      !!result(w.read(a.grains.state)).member(0) &&
      !result(w.read(b.grains.state)).member(0),
    "mount used a different flight",
  );
  check(
    !mountedEmitter(
      w,
      { state: a.grains.state, launches: b.grains.launches },
      state,
      id,
    ).accepted,
    "crossed flight was accepted",
  );
  result(w.dispose());
}

// A collection changes the receiver's centre and spin and removes the donor
// during the very solve that places the burst. A veto must roll back both.
for (const refuse of [false, true]) {
  const w = createTimedWorld(Symbol("collected nozzle"), {
    unit: "simulation ms",
    value: 100,
  });
  const donorName = Symbol("donor"),
    pickupName = Symbol("pickup");
  const box = (id: symbol, x: number, y: number, vx: number): InertialBox => ({
    id,
    x,
    y,
    sensor: true,
    shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.25 },
    motion: {
      kind: "dynamic with mass",
      massProperties: { mass: 1, inertia: 0.25 },
      vx,
    },
  });
  const [state, , receptions] = result(
    w.edit((d) =>
      assemblyWithReception(d, R, {
        gravity: { x: 0, y: 0 },
        bodies: [box(donorName, -0.2, 0.2, 2), box(pickupName, 0, 0, 0)],
      }),
    ),
  );
  const read = () => result(w.read(state));
  const donor = read().member(donorName)!,
    pickup = read().member(pickupName)!;
  const selected = reception({
    parcel: donor,
    pickup,
    action: { kind: "collect" },
  });
  const scope = Symbol("collected spray");
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(d, scope, ballistic({ frame: "world", x: zero, y: zero })),
        ),
      ),
    ),
  );
  const receiverMount = result(mountedEmitter(w, sparks.grains, state, pickup));
  const donorMount = result(mountedEmitter(w, sparks.grains, state, donor));
  const mark = { frame: { local: pickup }, x: 0.5, y: 0 };
  result(receiverMount.spray(mark, 1, local));
  const lost = result(
    donorMount.spray({ frame: { local: donor }, x: 0, y: 0 }, 1, local),
  );
  check(lost, "missing donor request");
  result(
    w.edit((d) => d.submit(receptions, "collect", selected, captureReception)),
  );
  let published: ReturnType<typeof w.time.advance> | undefined;
  if (refuse) {
    let seen = false;
    const veto = result(
      w.connect(
        [
          {
            role: "grains",
            accepts(frame: Flight<typeof scope>) {
              if (frame.member(0)) {
                seen = true;
                return false;
              }
              return true;
            },
          },
        ] as const,
        { grains: sparks.grains.state },
      ),
    );
    check(
      !w.time.elapse({ unit: "host ms", value: 117 }).accepted &&
        seen &&
        !!read().get(donor),
      "collection veto",
    );
    result(w.withdraw(veto));
    published = w.time.elapse({ unit: "host ms", value: 0 });
  } else published = w.time.advance(1);
  result(published);
  const frame = read(),
    pose = frame.get(pickup)!;
  check(
    !frame.get(donor) && !!pose.mass && Math.abs(pose.mass.centre.y) > 0.01,
    "displaced collected centre",
  );
  const born = result(w.read(sparks.grains.state));
  close(sample(born, 0), expected(pose, mark, "local"), 2e-6);
  close(sample(born, 0), [0.5479956, -0.0104573, 3.9573768, -0.2658992], 3e-5);
  check(
    !born.member(1) && !w.withdraw(lost).accepted,
    "collected donor request leaked",
  );
  check(
    published.transfers.filter(
      (entry) => entry.source === "Mounted grain burst",
    ).length === 1,
    "collected donor reported a launch",
  );
  result(w.dispose());
}

// Work per pulse depends on the number born, not the length of the sequence.
function pulseCost(length: number) {
  const { w, state, id } = setup([rotating], 100);
  const sparks = result(
    emitter(
      w,
      result(
        w.edit((d) =>
          flight(
            d,
            Symbol("cost"),
            ballistic({ frame: "world", x: zero, y: zero }),
          ),
        ),
      ),
    ),
  );
  const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
  const pattern: Spray<"local"> = {
    aim: "local",
    speed: local.speed,
    directions: Array.from({ length }, () => [1, 0] as const),
  };
  const stream = result(
    nozzle.sprayStream(
      { frame: { local: id }, x: 0.5, y: 0 },
      rate(2.5),
      pattern,
    ),
  );
  result(w.time.advance(3));
  const hypot = Math.hypot,
    freeze = Object.freeze;
  let normalizations = 0,
    arrays = 0;
  Math.hypot = (...values) => {
    normalizations++;
    return hypot(...values);
  };
  Object.freeze = ((value: unknown) => {
    if (Array.isArray(value)) arrays++;
    return freeze(value);
  }) as typeof Object.freeze;
  try {
    result(w.time.advance(1));
  } finally {
    Math.hypot = hypot;
    Object.freeze = freeze;
  }
  check(
    !!result(w.read(sparks.grains.state)).member(0),
    "cost probe missed birth",
  );
  result(stream.stop());
  result(w.dispose());
  return [normalizations, arrays];
}
close(pulseCost(1), pulseCost(216), 0.5);

// Run with node --expose-gc to check that pending work keeps snapshots only.
const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;
if (gc) {
  const nextTurn = () =>
    new Promise<void>((resolve) =>
      (
        globalThis as typeof globalThis & {
          setImmediate: (callback: () => void) => void;
        }
      ).setImmediate(resolve),
    );
  function detached(mounted: boolean, streaming: boolean) {
    const { w, state, id } = setup([rotating], 100);
    const sparks = result(
      emitter(
        w,
        result(
          w.edit((d) =>
            flight(
              d,
              Symbol("retention"),
              ballistic({ frame: "world", x: zero, y: zero }),
            ),
          ),
        ),
      ),
    );
    const nozzle = result(mountedEmitter(w, sparks.grains, state, id));
    const view = {};
    const mark = { frame: { local: id, view }, x: 0.5, y: 0, view };
    const row = [1, 0] as const;
    const pattern = {
      aim: mounted ? ("local" as const) : ("world" as const),
      speed: local.speed,
      directions: [row],
      view,
    };
    const speed = { ...rate(2), view };
    const refs = [
      view,
      mark,
      mark.frame,
      row,
      pattern,
      pattern.directions,
      speed,
    ].map((v) => new WeakRef(v));
    const at = { frame: "world" as const, x: 0.5, y: 0, view };
    refs.push(new WeakRef(at));
    if (streaming) {
      const stream = result(
        mounted
          ? nozzle.sprayStream(mark, speed, pattern)
          : sparks.sprayStream(at, speed, pattern as Spray<"world">),
      );
      result(stream.setRate(rate(3)));
      return { refs, keep: stream };
    }
    result(
      mounted
        ? nozzle.spray(mark, 1, pattern)
        : sparks.spray(at, 1, pattern as Spray<"world">),
    );
    return { refs, keep: w };
  }
  for (const mounted of [false, true])
    for (const streaming of [false, true]) {
      const { refs, keep } = detached(mounted, streaming);
      await nextTurn();
      gc();
      const retained = refs
        .map((ref, index) => (ref.deref() ? index : -1))
        .filter((index) => index >= 0);
      check(
        !retained.length,
        `${mounted ? "mounted" : "fixed"} ${streaming ? "stream" : "burst"} retained caller data ${retained}`,
      );
      check(keep, "keep live work");
      if ("stop" in keep) result(keep.stop());
      else result(keep.dispose());
    }
}
