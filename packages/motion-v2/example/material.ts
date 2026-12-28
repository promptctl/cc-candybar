import {
  captures,
  clearance,
  createWorld,
  exchangeMomentum,
  materialSystem,
  type Fixture,
  type Attachment,
  type Loading,
  type Supply,
  type MaterialFrame,
} from "@promptctl/candymotion";
import { initializeRapier, rapierFlight } from "@promptctl/candymotion/rapier";

await initializeRapier();
const suspension = { frequency: 24, dampingRatio: 0.52 };
const center = { x: 0, y: 0 };
function fixture(): Fixture {
  return { id: Symbol("spring scale"), mass: 1, center, suspension };
}
function bond(support: Fixture, x = 0): Attachment {
  return {
    id: Symbol(),
    endpoints: { support, piece: { id: Symbol(), mass: 1, radius: 1 } },
    rest: { x, y: 0 },
  };
}
const fixtureA = fixture();
function strike(share: number): Loading {
  return {
    kind: "load",
    stroke: { start: 0, duration: 0.1, travel: 4 },
    strength: { displacement: 4, waveSpeed: 120, frequency: 22, rebound: 0.45 },
    mounts: [0, 4].map((x) => ({
      bond: bond(fixtureA, x),
      input: { share, bearing: 0, spin: 0.05, lifetime: 1.8 },
    })),
  };
}
const socket = {
  translation: { frequency: 15, dampingRatio: 0.605 },
  rotation: { frequency: 31, dampingRatio: 0.9 },
  tolerance: 1.6,
  alignment: 0.19,
};
const feed: Supply = {
  kind: "supply",
  socket,
  start: 0,
  mounts: [
    {
      bond: bond(fixture()),
      input: {
        delay: 0.1,
        pose: { x: 20, y: -25, angle: 1, spin: 5, velocity: { x: 0, y: 15 } },
      },
    },
  ],
};
const field = { frequency: 120 };
function plane(gravity: number) {
  return rapierFlight({
    gravity,
    metresPerUnit: 0.01,
    floor: 40,
    friction: 0.27,
    restitution: 0.34,
    drag: 0.34,
  });
}

function run(energy: number, gravity: number) {
  const world = createWorld(Symbol());
  const load = strike(energy);
  const system = materialSystem(world, [load, feed], field, () =>
    plane(gravity),
  );
  const initial = world.read(system.reading);
  if (!initial.accepted) throw Error("No initial population");
  const frames: MaterialFrame[] = [];
  try {
    for (let t = 0; t < 360; t++) {
      const current = system.step();
      frames.push(current);
      if (current.idle) break;
    }
    if (
      initial.result.time !== 0 ||
      initial.result.fixtures[0]!.pieces[0]!.phase !== "attached"
    )
      throw Error("Later steps rewrote the accepted state");
    if (!frames.at(-1)?.idle) throw Error("Material did not settle");
    const released = (index: number) =>
      frames.find((f) => f.fixtures[0]!.pieces[index]!.phase === "free")!.time;
    if (released(0) !== 0.1 || released(1) !== clearance(load, field.frequency))
      throw Error("Fracture front skipped distance");
    const landed = frames.filter((f) => f.fixtures[1]!.capturedAt === f.time);
    if (landed.length !== 1 || !landed[0]!.fixtures[1]!.velocity)
      throw Error("Latch did not deliver its reaction once");
    const flight = frames
      .map((f) => f.fixtures[0]!.pieces[0]!)
      .filter((p) => p.phase === "free");
    if (
      !flight.some((p) => p.y > 34 && p.velocity.y < 0) ||
      flight.some((p) => p.y > 40.5)
    )
      throw Error("Missing plane contact");
    return frames[27]!.fixtures[0]!.pieces[0]!;
  } finally {
    system.dispose();
    if (world.read(system.reading).accepted)
      throw Error("A retired population remained readable");
  }
}
const first = run(0.25, 240),
  strong = run(1, 240),
  heavy = run(0.25, 480);
if (Math.abs(strong.x - 2 * first.x) > 0.001 || heavy.y <= first.y)
  throw Error("Work or gravity failed to affect flight");

const world = createWorld(Symbol());
const bad = strike(0.5);
let acquired = false,
  rejected = false;
try {
  materialSystem(
    world,
    [
      {
        ...bad,
        mounts: [bad.mounts[0]!, { ...bad.mounts[1]!, bond: bond(fixture()) }],
      },
    ],
    field,
    () => {
      acquired = true;
      return plane(0);
    },
  );
} catch (e) {
  rejected = e instanceof RangeError;
}
if (!rejected || acquired || world.revision)
  throw Error("A missing anchor partially installed a population");

// Reject a real release while a reader requires the support to stay
// intact. Removing that reader must resume at the rejected instant.
const suspended = materialSystem(world, [strike(0.25)], field, () =>
  plane(240),
);
const hold = world.connect(
  [
    {
      role: "press",
      accepts: (state: MaterialFrame) =>
        state.fixtures[0]!.pieces.every((p) => p.phase === "attached"),
    },
  ],
  { press: suspended.reading },
);
if (!hold.accepted) throw Error("Could not connect an intact press");
suspended.sample(11 / field.frequency);
const revision = world.revision;
let refused = false;
try {
  suspended.step();
} catch (error) {
  refused = error instanceof Error && error.message === "incompatible endpoint";
}
const retained = world.read(suspended.reading);
if (
  !refused ||
  !retained.accepted ||
  world.revision !== revision ||
  retained.result.time !== 11 / field.frequency
)
  throw Error("A refused release changed an accepted interval");
if (!world.withdraw(hold.result).accepted || suspended.step().time !== 0.1)
  throw Error("A refused release skipped a solver interval");
const resumed = suspended.sample(28 / field.frequency).fixtures[0]!.pieces[0]!;
if (resumed.x !== first.x || resumed.y !== first.y)
  throw Error("Retrying a release changed the subsequent trajectory");
suspended.dispose();

const before = { x: -6, y: 0 },
  after = { x: 6, y: 0 };
if (
  !captures(socket, before, after, 0) ||
  captures(socket, before, after, 0.2) ||
  captures(socket, before, { x: 6, y: 12 }, 0)
)
  throw Error("Invalid swept capture");
const pair = [
  { x: 0, y: 0, velocity: { x: 1, y: 0 }, mass: 1 },
  { x: 2, y: 0, velocity: { x: -2, y: 0 }, mass: 2 },
];
let count = 0,
  balance = 0;
exchangeMomentum(pair, 5, 2, (p, a) => {
  count++;
  balance += a.x * p.mass;
});
if (count !== 2 || balance !== 0)
  throw Error("Air exchange created net impulse");

function observed(times: number[]) {
  const system = materialSystem(
    createWorld(Symbol()),
    [strike(0.3), feed],
    field,
    () => plane(240),
  );
  try {
    for (const t of times) system.sample(t);
    const reading = system.sample(0.276);
    if (reading.time !== 0.276)
      throw Error("Rounded display time to a simulation tick");
    return JSON.stringify(reading);
  } finally {
    system.dispose();
  }
}
if (observed([0.001, 0.002, 0.1, 0.15, 0.22, 0.275]) !== observed([]))
  throw Error("Display rate changed motion");

// A weaker actuator reaches its own stop and can rest there without
// rupturing the bond. Reordering the supports needs no new timing rule.
const weak = strike(0.25);
const press = materialSystem(
  createWorld(Symbol()),
  [{ ...weak, stroke: { ...weak.stroke, travel: 2 } }],
  field,
  () => plane(240),
);
try {
  const held = press.sample(0.5);
  if (
    !held.idle ||
    held.fixtures[0]?.displacement !== 2 ||
    held.fixtures[0].pieces.some((p) => p.phase !== "attached")
  )
    throw Error("A subcritical load broke the support or failed to rest");
} finally {
  press.dispose();
}

const observer = createWorld(Symbol());
const pop = materialSystem(observer, [feed], field, () => plane(240));
const accepted = pop.sample(0.25);
const pose = accepted.fixtures[0]!.pieces[0]!;
if (Reflect.set(pose.velocity, "x", 999))
  throw Error("A reading can steer its own flight");
const state = observer.read(pop.reading);
if (!state.accepted || state.result.time !== accepted.time)
  throw Error("World missed the accepted step");
pop.dispose();

const unstarted = createWorld(Symbol());
const absent = new Error("No solver");
try {
  materialSystem(unstarted, [feed], field, () => {
    throw absent;
  });
  throw Error("Missing provider went unnoticed");
} catch (e) {
  if (e !== absent || unstarted.revision !== 0) throw e;
}
