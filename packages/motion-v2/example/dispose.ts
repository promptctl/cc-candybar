import {
  claim,
  createWorld,
  type Location,
  type Outcome,
} from "@promptctl/candymotion";
function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
const stage = Symbol("stage"),
  id = Symbol("position");
for (const reverse of [false, true]) {
  let users = 0,
    releases = 0,
    allocations = 0;
  function allocate(): Location<number> {
    users++;
    allocations++;
    let value = 3;
    return {
      read: () => value,
      prepare(next) {
        return {
          read: () => next,
          publish() {
            value = next;
          },
        };
      },
      retire() {
        if (--users === 0) releases++;
      },
    };
  }
  function scene() {
    const w = createWorld(stage);
    const [point, slot, attachment, holder] = result(
      w.edit((d) => {
        const point = d.admit(allocate),
          slot = d.slot({ id, initial: 1 });
        return [
          point,
          slot,
          d.connect(["point"], { point }),
          d.connect(["point", claim("slot")], { point, slot }),
        ] as const;
      }),
    );
    const sample = result(w.read(point));
    return { w, point, slot, attachment, holder, sample };
  }
  const a = scene(),
    b = scene();
  const first = reverse ? b : a,
    last = reverse ? a : b;
  result(first.w.withdraw(first.attachment));
  if (first.w.withdraw(first.point).accepted)
    throw Error("dropped a required provider");
  result(first.w.dispose());
  const stamp = first.w.revision;
  for (const attempt of [
    first.w.read(first.point),
    first.w.withdraw(first.holder),
    first.w.set(first.slot, 7),
    first.w.dispose(),
    first.w.admit(allocate),
    first.w.edit(() => {
      throw Error("ran a disposed edit");
    }),
  ]) {
    if (
      attempt.accepted ||
      attempt.cause !== "disposed world" ||
      attempt.revision !== stamp
    )
      throw Error("live access after disposal");
  }
  if (users !== 1 || releases !== 0 || allocations !== 2)
    throw Error("lost peer ownership");
  result(last.w.set(last.point, 11));
  if (
    result(last.w.read(last.point)) !== 11 ||
    first.sample !== 3 ||
    last.w.withdraw(last.slot).accepted
  )
    throw Error("changed a peer or detached data");
  result(last.w.dispose());
  if (Number(users) !== 0 || Number(releases) !== 1 || allocations !== 2)
    throw Error("shared resource release");
}

const world = createWorld(stage);
let released = 0;
const value = result(
  world.admit<number>(() => ({
    read: () => 4,
    prepare: (next) => ({ read: () => next, publish() {} }),
    retire() {
      released++;
    },
  })),
);
const one = result(world.connect([0], [value]));
const two = result(world.connect(["position"], { position: value }));
result(world.withdraw(one));
result(world.withdraw(two));
if (released || result(world.read(value)) !== 4)
  throw Error("last use owned the endpoint");
result(world.withdraw(value));
result(world.dispose());
if (released !== 1) throw Error("double retirement");

for (const phase of ["declaration", "result", "capture"]) {
  const w = createWorld(stage);
  const log: string[] = [];
  function allocate(key: string): Location<number> {
    log.push(key);
    return {
      read: () => 1,
      prepare(value) {
        return { read: () => value, publish() {} };
      },
      retire() {
        log.push("-" + key);
      },
    };
  }
  const stopped = w.edit((d) => {
    if (phase === "declaration") result(w.dispose());
    const item = d.admit(() => allocate("first"));
    d.install({ id, initial: { p: 1 } }, (value) => {
      if (phase === "capture") result(w.dispose());
      return { ...value };
    });
    d.admit(() => allocate("last"));
    if (phase === "result")
      return Object.defineProperty([item] as const, 0, {
        get() {
          result(w.dispose());
          return item;
        },
      });
    return [item] as const;
  });
  if (
    stopped.accepted ||
    stopped.cause !== "disposed world" ||
    w.revision !== 1 ||
    log.join() !== (phase === "capture" ? "first,-first" : "")
  )
    throw Error("provider work outlived disposal");
}

// A returned tuple and a provider can both select values through getters.
// Once one selection ends the world, no later application lookup is needed.
for (const phase of ["before results", "first result", "first endpoint"]) {
  const w = createWorld(stage);
  function unexpected(): never {
    throw Error("lookup after disposal");
  }
  const stopped = w.edit((d) => {
    const a = d.install({ id, initial: 1 });
    if (phase === "first endpoint") {
      d.connect(["x", "y"], {
        get x() {
          result(w.dispose());
          return a;
        },
        get y() {
          return unexpected();
        },
      });
    }
    if (phase === "before results") result(w.dispose());
    const names = [a, a] as const;
    return Object.defineProperties(names, {
      0: {
        get() {
          if (phase === "first result") result(w.dispose());
          else unexpected();
          return a;
        },
      },
      1: { get: unexpected },
    });
  });
  if (
    stopped.accepted ||
    stopped.cause !== "disposed world" ||
    stopped.revision !== 1
  )
    throw Error("completed a disposed edit");
}

const declaring = createWorld(stage);
const interrupted = declaring.connect(
  [
    {
      role: "width",
      get accepts() {
        result(declaring.dispose());
        return (n: number) => n > 0;
      },
    },
  ],
  {
    get width(): never {
      throw Error("selected a provider after disposal");
    },
  },
);
if (interrupted.accepted || interrupted.cause !== "disposed world")
  throw Error("late selection");
