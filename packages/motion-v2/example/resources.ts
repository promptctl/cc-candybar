import {
  createWorld,
  type Location,
  type Outcome,
} from "@promptctl/candymotion";
function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}

const world = createWorld(Symbol("stage"));
const log: string[] = [];
const refusal = Error("second support unavailable");
const live = new Set<string>();

function support(
  name: string,
  initial: number,
  refuse = false,
): () => Location<number> {
  return () => {
    if (live.has(name)) throw Error("reused a live support");
    live.add(name);
    log.push("+" + name);
    function retire(): undefined {
      if (!live.delete(name)) throw Error("released twice");
      log.push("-" + name);
    }
    if (refuse) {
      retire();
      throw refusal;
    }
    let held = initial;
    return {
      read() {
        if (!live.has(name)) throw Error("read a retired support");
        return held;
      },
      prepare(next) {
        return {
          read: () => next,
          publish() {
            held = next;
          },
        };
      },
      retire,
    };
  };
}
const positive = (n: number) => n > 0;
const spring = [
  { role: "a", accepts: positive },
  { role: "b", accepts: positive },
] as const;
const [left, right, old] = result(
  world.edit((edit) => {
    const a = edit.admit(support("L", 11));
    const b = edit.admit(support("R", 3));
    return [a, b, edit.connect(spring, { a, b })] as const;
  }),
);
const id = Symbol("load");
const slow = result(world.install({ id, initial: 2 }));
const fast = result(world.install({ id, initial: 5 }));
const last = world.revision;
function swap(value: number, provider: () => Location<number>) {
  log.length = 0;
  return world.edit((edit) => {
    edit.withdraw(left);
    edit.withdraw(right);
    edit.withdraw(old);
    edit.set(slow, 8);
    edit.set(fast, 9);
    const a = edit.admit(support("A", value));
    const b = edit.admit(provider);
    return [a, b, edit.connect(spring, { a, b })] as const;
  });
}
for (const denied of [true, false]) {
  const provider = support("B", 4, denied);
  const failure = swap(denied ? 7 : -1, provider);
  if (failure.accepted || "result" in failure)
    throw Error("accepted partial replacement");
  if (denied) {
    if (
      failure.cause !== "provider refused" ||
      failure.target !== provider ||
      failure.error !== refusal
    )
      throw Error("lost provider refusal");
  } else if (failure.cause !== "incompatible endpoint" || failure.role !== "a")
    throw Error("lost role refusal");
  if (
    log.join() !== "+A,+B,-B,-A" ||
    [...live].join() !== "L,R" ||
    world.revision !== last ||
    result(world.read(left)) !== 11 ||
    result(world.read(right)) !== 3 ||
    result(world.read(slow)) !== 2 ||
    result(world.read(fast)) !== 5 ||
    world.set(left, 0).accepted ||
    world.withdraw(right).accepted
  )
    throw Error("rollback lost the old assembly");
}
const [a, b, link] = result(swap(7, support("B", 4)));
if (
  log.join() !== "+A,+B,-L,-R" ||
  world.revision !== last + 1 ||
  result(world.read(a)) !== 7 ||
  result(world.read(b)) !== 4 ||
  result(world.read(slow)) !== 8 ||
  result(world.read(fast)) !== 9 ||
  world.read(left).accepted ||
  world.set(b, 0).accepted
)
  throw Error("unsuccessful retry");
result(
  world.edit((edit) => {
    edit.withdraw(link);
    edit.withdraw(a);
    edit.withdraw(b);
  }),
);
if (live.size) throw Error("leaked support");

// A temporary write buffer has a shorter lifetime than the location.
let blocked = true;
function buffered(name: string): Location<number> {
  let value = 4;
  return {
    read: () => value,
    prepare(next) {
      if (blocked && name === "Y") throw refusal;
      log.push("+" + name);
      return {
        read: () => next,
        publish() {
          value = next;
          log.push("=" + name);
        },
        discard() {
          log.push("-" + name);
        },
      };
    },
    retire() {
      log.push("retire " + name);
    },
  };
}
const x = result(world.admit(() => buffered("X")));
const y = result(world.admit(() => buffered("Y")));
result(world.connect([spring[1]], { b: y }));
function update(next: number) {
  log.length = 0;
  return world.edit((edit) => {
    edit.admit(support("Z", 2));
    edit.set(x, 6);
    edit.set(y, next);
  });
}
const before = world.revision;
const declined = update(3);
if (
  declined.accepted ||
  declined.cause !== "provider refused" ||
  declined.target !== y ||
  declined.error !== refusal ||
  log.join() !== "+Z,+X,-X,-Z"
)
  throw Error("leaked a previous write buffer");
blocked = false;
const failed = update(0);
if (
  failed.accepted ||
  log.join() !== "+Z,+X,+Y,-Y,-X,-Z" ||
  result(world.read(x)) !== 4 ||
  result(world.read(y)) !== 4 ||
  world.revision !== before
)
  throw Error("released a live value instead of its provisional storage");
log.length = 0;
result(
  world.edit((edit) => {
    edit.set(x, 6);
    edit.set(y, 3);
  }),
);
if (
  log.join() !== "+X,+Y,=X,=Y" ||
  result(world.read(x)) !== 6 ||
  result(world.read(y)) !== 3
)
  throw Error("failed to publish write buffers");

let releases = 0,
  selected = 0;
const reusable = result(
  world.admit<number>(() => ({
    ...buffered("T"),
    prepare(next) {
      return {
        read: () => next,
        publish() {
          throw Error("unexpected publication");
        },
        get discard() {
          if (++selected > 1) return undefined;
          return function (this: { read: () => number }): undefined {
            if (this.read() !== 0) throw Error("lost pending buffer");
            releases++;
          };
        },
      };
    },
  })),
);
result(world.connect([spring[0]], { a: reusable }));
if (world.set(reusable, 0).accepted || selected !== 1 || releases !== 1)
  throw Error("lost the selected release");
const panel = { id, initial: { width: 3 } };
const stamp = world.revision;
const failure = world.edit((edit) => {
  edit.admit(support("P", 1));
  edit.install(panel, () => {
    throw refusal;
  });
});
if (
  failure.accepted ||
  failure.cause !== "provider refused" ||
  failure.target !== panel ||
  failure.error !== refusal ||
  world.revision !== stamp ||
  live.has("P")
)
  throw Error("failed capture kept a provisional resource");

for (const end of ["dispose", "withdraw"]) {
  const stage = createWorld(Symbol());
  let released = false,
    value = 7;
  const mount = result(
    stage.admit<number>(() => ({
      read: () => value,
      get prepare() {
        const action =
          end === "dispose" ? stage.dispose() : stage.withdraw(mount);
        if (action.accepted || action.cause !== "provider read in progress")
          throw Error("unprotected method lookup");
        return (next: number) => {
          if (released) throw Error("prepared a retired location");
          return {
            read: () => next,
            publish(): undefined {
              value = next;
            },
          };
        };
      },
      retire() {
        released = true;
      },
    })),
  );
  result(stage.set(mount, 8));
  if (result(stage.read(mount)) !== 8 || released)
    throw Error("lost location during lookup");
  result(stage.dispose());
}
