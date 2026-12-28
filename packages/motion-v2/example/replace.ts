import { createWorld, type Outcome } from "@promptctl/candymotion";

function result<T>(outcome: Outcome<T>) {
  if (!outcome.accepted) throw Error(outcome.cause);
  return outcome.result;
}
const scope = Symbol("stage"),
  pin = Symbol("pin");
const point = { id: pin, initial: 4 };
const positive = (n: number) => n > 0;
const hands = [
  { role: "left", accepts: positive },
  { role: "right", accepts: positive },
] as const;
for (const first of [true, false]) {
  const world = createWorld(scope);
  const [a, b, spring] = result(
    world.edit((d) => {
      const left = d.install(point),
        right = d.install(point);
      return [left, right, d.connect(hands, { left, right })] as const;
    }),
  );
  function replace(length: number) {
    return world.edit((d) => {
      if (first) d.withdraw(spring);
      const left = d.replace(a, point);
      const right = d.replace(b, { id: pin, initial: length });
      const joint = d.connect(hands, { left, right });
      if (!first) d.withdraw(spring);
      return [left, right, joint] as const;
    });
  }
  const start = world.revision;
  const failed = replace(-1);
  if (
    failed.accepted ||
    failed.cause !== "incompatible endpoint" ||
    failed.role !== "right" ||
    world.set(a, 0).accepted ||
    world.set(b, 0).accepted ||
    world.revision !== start
  )
    throw Error("lost prior spring");
  const [left, right, joint] = result(replace(5));
  if (
    world.revision !== start + 1 ||
    result(world.read(right)) !== 5 ||
    world.set(b, 6).accepted ||
    world.withdraw(spring).accepted
  )
    throw Error("reused spring lifetime");
  result(
    world.edit((d) => {
      d.withdraw(left);
      d.withdraw(right);
      d.withdraw(joint);
    }),
  );
  if (
    world.read(left).accepted ||
    world.read(right).accepted ||
    world.revision !== start + 2
  )
    throw Error("partial withdrawal");
}

for (const first of [true, false]) {
  const world = createWorld(scope);
  const below = { role: "max", accepts: (value: number) => value < 6 } as const;
  const above = { role: pin, accepts: positive } as const;
  const exact = {
    role: "exact",
    accepts: (value: number) => value === 6,
  } as const;
  const length = result(world.install(point));
  const tight = result(
    world.connect([below, above], { max: length, [pin]: length }),
  );
  const loose = result(world.connect([above], { [pin]: length }));
  function change(value: number) {
    return world.edit((d) => {
      if (first) d.set(length, value);
      const fixed = d.connect([exact], { exact: length });
      d.withdraw(tight);
      if (!first) d.set(length, value);
      return [fixed] as const;
    });
  }
  const at = world.revision;
  const refused = change(0);
  const other = change(5);
  if (
    refused.accepted ||
    refused.cause !== "incompatible endpoint" ||
    refused.role !== pin ||
    other.accepted ||
    other.cause !== "incompatible endpoint" ||
    other.role !== "exact" ||
    world.set(length, 6).accepted ||
    world.revision !== at ||
    result(world.read(length)) !== 4
  )
    throw Error("tested the wrong set of requirements");
  const [fixed] = result(change(6));
  if (world.revision !== at + 1 || result(world.read(length)) !== 6)
    throw Error("failed to lift one constraint");
  const blocked = world.edit((d) => {
    d.withdraw(length);
    d.withdraw(fixed);
  });
  if (
    blocked.accepted ||
    blocked.cause !== "required endpoint" ||
    blocked.role !== pin ||
    world.set(length, 5).accepted
  )
    throw Error("lost surviving use");
  result(
    world.edit((d) => {
      d.withdraw(fixed);
      d.set(length, 5);
    }),
  );
  if (world.set(length, 0).accepted) throw Error("lost positive rule");
  result(
    world.edit((d) => {
      d.set(length, 0);
      d.withdraw(loose);
    }),
  );
  const conflict = world.edit((d) => {
    d.set(length, 1);
    d.withdraw(length);
  });
  if (
    conflict.accepted ||
    conflict.cause !== "conflicting writes" ||
    result(world.read(length)) !== 0
  )
    throw Error("wrote a retired value");
  result(world.withdraw(length));
}

// A packed provider can move its cursor immediately after each declaration.
const stage = createWorld(scope);
const a = result(stage.install(point));
const b = result(stage.install(point));
const provider = { selected: a };
const [first, second] = result(
  stage.edit((edit) => {
    const one = edit.connect(["selected"], provider);
    provider.selected = b;
    return [one, edit.connect(["selected"], provider)] as const;
  }),
);
if (stage.withdraw(a).accepted || stage.withdraw(b).accepted)
  throw Error("retargeted the first use");
result(stage.withdraw(second));
result(stage.withdraw(b));
if (stage.withdraw(a).accepted)
  throw Error("second withdrawal removed both uses");
result(stage.withdraw(first));
result(stage.withdraw(a));

const rows = [11, 23];
let cursor = 0;
const reading = {
  id: pin,
  get initial() {
    return rows[cursor];
  },
};
const [head, tail] = result(
  stage.edit((edit) => {
    const x = edit.install(reading);
    cursor++;
    return [x, edit.install(reading)] as const;
  }),
);
if (result(stage.read(head)) !== 11 || result(stage.read(tail)) !== 23)
  throw Error("retargeted an initial reading");
