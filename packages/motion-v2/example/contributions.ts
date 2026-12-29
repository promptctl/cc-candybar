import {
  createWorld,
  type AppliedLoad,
  type LoadReceiver,
  propose,
  type Receiver,
  type Point,
} from "@promptctl/candymotion";
import {
  radiationPressure,
  type Load,
  type Surface,
  type Intensity,
} from "./radiation.js";
import { drag, type Impulse, type Motion, type Air } from "./drag.js";
import { result } from "./result.js";

const plate = Symbol("plate");
const target: LoadReceiver<typeof plate, "N"> = { id: plate, accepts: "N" };
type Force = AppliedLoad<typeof target>;
type Body = Receiver<Load, readonly Force[]>;
let deliveries = 0;
const body: Body = {
  receive(loads) {
    deliveries++;
    return loads.map((load) => ({ ...load, target }));
  },
};
const apply = propose<Load, readonly Force[]>;
const supplied = (receiver: Body, load: Load) => ({
  receiver,
  inputs: [load] as const,
});

const world = createWorld(Symbol());
const at: Point<"world"> = { frame: "world", x: 3, y: 7 };
const surface: Surface = { at, projectedArea: { unit: "m²", value: 2 } };
const intensity: Intensity = { unit: "W/m²", value: 299792458 };
const authored: Load = {
  at,
  x: { unit: "N", value: 2 },
  y: { unit: "N", value: 0 },
};
const shape = result(
  world.install({ id: Symbol(), initial: surface }, (v) => v),
);
const beam = result(
  world.install({ id: Symbol(), initial: intensity }, (v) => v),
);
const receiving = result(world.install({ id: plate, initial: body }, (v) => v));
const input = result(
  world.install({ id: Symbol(), initial: authored }, (v) => v),
);
const submitted = result(
  world.bind(
    apply,
    ["body", "load"],
    { body: receiving, load: input },
    supplied,
  ),
);
const calculated = result(
  world.bind(
    apply,
    ["body", "surface", "intensity"],
    { body: receiving, surface: shape, intensity: beam },
    (body, surface, intensity) =>
      supplied(body, radiationPressure({ surface, intensity })),
  ),
);
function check(query: typeof submitted, expected: number) {
  const before = world.revision;
  const calls = deliveries;
  const forces = result(world.evaluate(query));
  const [force] = forces;
  if (
    deliveries !== calls + 1 ||
    forces.length !== 1 ||
    !force ||
    force.target.id !== plate ||
    force.at.frame !== "world" ||
    force.at.x !== 3 ||
    force.at.y !== 7 ||
    force.x.value !== expected ||
    force.x.unit !== "N" ||
    force.y.value !== 0 ||
    world.revision !== before
  )
    throw Error("changed contribution");
}
check(submitted, 2);
check(calculated, 2);
check(calculated, 2);
result(world.set(beam, { unit: "W/m²", value: 0 }));
check(submitted, 2);
check(calculated, 0);
result(world.set(input, { ...authored, x: { unit: "N", value: 9 } }));
check(submitted, 9);
check(calculated, 0);
if (world.withdraw(receiving).accepted) throw Error("lost receiver");
const missing = world.bind(
  apply,
  ["body", "load"],
  { body: undefined, load: input },
  supplied,
);
if (
  missing.accepted ||
  missing.cause !== "missing endpoint" ||
  missing.role !== "body"
)
  throw Error("missing receiver");

const wind: Air = { sample: () => ({ unit: "m/s", value: 4 }) };
function reaction(motion: Motion): Impulse {
  const applied = drag({
    motion,
    wind,
    time: { unit: "simulation tick", value: 4 },
    duration: { unit: "simulation s", value: 0.1 },
  });
  return { unit: "N s", value: -applied.value };
}
const a = reaction({ position: at, velocity: { unit: "m/s", value: 0 } });
const b = reaction({
  position: { ...at, x: 4 },
  velocity: { unit: "m/s", value: 6 },
});
const air: Receiver<Impulse, Impulse> = {
  receive: (inputs) => ({
    unit: "N s",
    value: inputs.reduce((total, entry) => total + entry.value, 0),
  }),
};
const endpoint = result(
  world.install({ id: Symbol(), initial: air }, (v) => v),
);
const left = result(world.install({ id: Symbol(), initial: a }, (v) => v));
const right = result(world.install({ id: Symbol(), initial: b }, (v) => v));
for (const [x, y] of [
  [left, right],
  [right, left],
] as const) {
  const combined = result(
    world.bind(
      propose<Impulse, Impulse>,
      ["air", "x", "y"],
      { air: endpoint, x, y },
      (receiver, x, y) => ({ receiver, inputs: [x, y] }),
    ),
  );
  if (result(world.evaluate(combined)).value !== -0.2)
    throw Error("air reaction");
  result(world.set(right, { unit: "N s", value: 0 }));
  if (result(world.evaluate(combined)).value !== -0.4)
    throw Error("missed source");
  result(world.set(right, b));
}
function invalid(screen: Point<"screen">) {
  // @ts-expect-error A sampling-only field cannot receive a reaction.
  const receiver: Receiver<Impulse, Impulse> = wind;
  // @ts-expect-error A force cannot be supplied in place of impulse.
  propose({ receiver: air, inputs: [authored.x] });
  // @ts-expect-error Screen coordinates do not specify an application point.
  body.receive([{ ...authored, at: screen }]);
  void receiver;
}
void invalid;
