import { createWorld, type Location } from "@promptctl/candymotion";

import { result } from "./result.js";

const scope = Symbol("stage");
const world = createWorld(scope),
  peer = createWorld(scope);
const description = { id: Symbol("stiffness"), initial: 4 };
const a = result(world.install(description));
const b = result(world.install(description));
const foreign = result(peer.install(description));
const retired = result(world.install(description));
result(world.withdraw(retired));
const limit = { role: "right", accepts: (value: number) => value < 6 } as const;
result(world.connect([limit], { right: b }));
const before = world.revision;
for (const [target, next, cause] of [
  [b, 6, "incompatible endpoint"],
  [a, 9, "conflicting writes"],
  [retired, 7, "inactive reference"],
  [foreign, 8, "inactive reference"],
] as const) {
  const attempt = world.edit((edit) => {
    edit.set(a, 9);
    edit.set(target, next);
  });
  if (
    attempt.accepted ||
    attempt.cause !== cause ||
    attempt.target !== target ||
    attempt.revision !== before ||
    world.revision !== before ||
    result(world.read(a)) !== 4 ||
    result(world.read(b)) !== 4
  )
    throw Error("a rejected edit changed an endpoint");
}
result(
  world.edit((edit) => {
    edit.set(a, 9);
    edit.set(b, 5);
  }),
);
if (
  world.revision !== before + 1 ||
  result(world.read(a)) !== 9 ||
  result(world.read(b)) !== 5
)
  throw Error("split revision");
result(world.set(a, 3));
result(world.set(b, 3));
if (world.revision !== before + 3) throw Error("merged distinct changes");

const rows = new Float64Array([1, 4]);
const pending: Array<() => void> = [];
function row(index: 0 | 1): Location<number> {
  return {
    read: () => rows[index]!,
    prepare(value) {
      if (index === 1) pending.shift()?.();
      return {
        read: () => value,
        publish() {
          rows[index] = value;
        },
      };
    },
    retire() {},
  };
}
const left = result(world.admit(() => row(0)));
const right = result(world.admit(() => row(1)));
const pair = (x: number, y: number) =>
  world.edit((edit) => {
    edit.set(left, x);
    edit.set(right, y);
  });
const start = world.revision;
pending.push(() => {
  if (
    world.revision !== start ||
    result(world.read(left)) !== 1 ||
    result(world.read(right)) !== 4
  )
    throw Error("published during preparation");
});
result(pair(4, 5));
// A later preparation can publish its own edit to a staged destination.
pending.push(() => result(world.set(left, 6)));
const conflict = pair(2, 3);
if (
  conflict.accepted ||
  conflict.cause !== "conflicting writes" ||
  rows.join() !== "6,5"
)
  throw Error("stale whole assignment");
result(world.set(left, 4));
const prior = world.revision;
pending.push(() => result(world.connect([limit], { right: left })));
const late = pair(9, 11);
if (
  late.accepted ||
  late.cause !== "incompatible endpoint" ||
  late.target !== left ||
  world.revision !== prior + 1 ||
  rows.join() !== "4,5"
)
  throw Error("missed a new constraint");

pending.push(() => result(world.withdraw(right)));
const stale = world.edit((edit) => {
  edit.set(right, 12);
  edit.set(left, 5);
});
if (
  stale.accepted ||
  stale.target !== right ||
  world.revision !== prior + 2 ||
  rows.join() !== "4,5"
)
  throw Error("overwrote a reentrant edit");

function invalid() {
  // @ts-expect-error The declaration must finish synchronously.
  world.edit(async (edit) => {
    edit.set(left, 4);
  });
  // @ts-expect-error Writes retain the endpoint's input type.
  world.edit((edit) => edit.set(left, "4"));
}

// The provider can submit another edit but cannot extend the current one.
const delayed: Array<() => void> = [];
const panel = result(
  world.install({ id: scope, initial: { width: 2 } }, (value) => {
    delayed.shift()?.();
    return { ...value };
  }),
);
function closed(command: () => void) {
  try {
    command();
  } catch (error) {
    if (error instanceof Error && error.message === "edit already submitted")
      return;
    throw error;
  }
  throw Error("changed a submitted edit");
}
const stamp = world.revision;
result(
  world.edit((edit) => {
    edit.set(panel, { width: 10 });
    delayed.push(() => {
      closed(() => edit.set(b, 5));
      closed(() => edit.set(panel, { width: 17 }));
      result(world.set(a, 7));
    });
  }),
);
if (
  world.revision !== stamp + 2 ||
  result(world.read(panel)).width !== 10 ||
  result(world.read(a)) !== 7 ||
  result(world.read(b)) !== 3
)
  throw Error("changed the original write set");

for (const unavailable of [foreign, retired]) {
  delayed.push(() => {
    throw Error("prepared an impossible group");
  });
  const attempt = world.edit((edit) => {
    edit.set(panel, { width: 14 });
    edit.set(unavailable, 4);
  });
  if (
    attempt.accepted ||
    attempt.target !== unavailable ||
    attempt.cause !== "inactive reference" ||
    delayed.length !== 1
  )
    throw Error("late membership check");
  delayed.shift();
}

const transient = result(world.install(description));
const from = world.revision;
delayed.push(() => result(world.withdraw(transient)));
const invalidated = world.edit((edit) => {
  edit.set(transient, 7);
  edit.set(panel, { width: 15 });
});
if (
  invalidated.accepted ||
  invalidated.target !== transient ||
  world.revision !== from + 1 ||
  result(world.read(panel)).width !== 10
)
  throw Error("lost a retirement during preparation");
void invalid;
