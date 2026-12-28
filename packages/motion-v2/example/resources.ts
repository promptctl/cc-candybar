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
