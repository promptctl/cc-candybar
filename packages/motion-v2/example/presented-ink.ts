import "./raster-input.js";
import "./retained-lifetime.js";
import {
  fadeAt,
  createTimedWorld,
  flight,
  picture,
  pictureSurface,
  presenter,
  Region,
  retained,
  samplePosition,
  type CommittedPosition,
  type Face,
} from "@promptctl/candymotion";
import { constant, launch } from "./grain-seeds.js";
import { result } from "./result.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const near = (a: number, b: number) => Math.abs(a - b) < 1e-12;
const sim = (value: number) => ({ unit: "simulation ms" as const, value });
const host = (value: number) => ({ unit: "host ms" as const, value });
const id = Symbol("moving ink"),
  replacement = Symbol("recycled ink");
const start: CommittedPosition = {
  id,
  at: sim(0),
  point: { frame: "world", x: 0, y: 0 },
};
const end: CommittedPosition = {
  id,
  at: sim(20),
  point: { frame: "world", x: 0.02, y: 0 },
};
const five = samplePosition(start, end, sim(5));
const fifteen = samplePosition(start, end, sim(15));
check(
  near(five.point.x, 0.005) &&
    near(fifteen.point.x, 0.015) &&
    five.at.value === 5 &&
    fifteen.at.value === 15,
  "committed interpolation",
);
const slow = samplePosition(start, end, sim(5 + (0.045 * 1000) / 60));
check(near((slow.point.x - five.point.x) * 2000, 1.5), "slow host gap");
const reused = samplePosition(start, { ...end, id: replacement }, sim(5));
check(
  reused.id === replacement &&
    reused.at.value === 20 &&
    reused.point.x === 0.02,
  "no interpolation into a recycled lifetime",
);

// The picture used for drawing is also the picture used for picking.
const view = Symbol("camera"),
  faceFrame = Symbol("ink");
const face: Face<typeof faceFrame> = {
  representation: faceFrame,
  domain: "face" as const,
  id: Symbol("ink face"),
};
const px = (value: number) => ({ unit: "px" as const, value });
const clip = new Region(view, [
  [
    { frame: view, x: 0, y: 0 },
    { frame: view, x: 200, y: 0 },
    { frame: view, x: 200, y: 200 },
    { frame: view, x: 0, y: 200 },
  ],
]);
const ink = new Region(faceFrame, [
  [
    { frame: faceFrame, x: -0.00025, y: -0.001 },
    { frame: faceFrame, x: 0.00025, y: -0.001 },
    { frame: faceFrame, x: 0.00025, y: 0.001 },
    { frame: faceFrame, x: -0.00025, y: 0.001 },
  ],
]);
const surface = pictureSurface<typeof view, typeof faceFrame, symbol>(view);
function display(sample: CommittedPosition) {
  const image = picture<typeof view, typeof faceFrame, symbol>(
    view,
    { x: 0, y: 0, scale: 1 },
    clip,
    {
      eye: [0, 0, 0],
      viewport: { width: px(200), height: px(200), focalLength: px(100) },
    },
    [
      {
        face,
        region: ink,
        plane: {
          frame: faceFrame,
          origin: [80 * sample.point.x, 0, 4],
          u: [80, 0, 0],
          v: [0, 80, 0],
        },
        rule: { kind: "surface", action: undefined },
      },
    ],
  );
  check(surface.complete(surface.submit(image)), "display sample");
  return (x: number) => surface.pick({ x, y: 100 }).kind === "surface";
}
let pick = display(five);
check(pick(110) && !pick(130), "pick at 5 mm");
pick = display(fifteen);
check(pick(130) && !pick(110), "pick at 15 mm");
pick = display(slow);
check(pick(100 + slow.point.x * 2000), "pick at slow sampled position");

// A deterministic host can deliver even a cancelled callback.
const callbacks: Array<() => void> = [];
let cancellations = 0;
function schedule(draw: () => void) {
  callbacks.push(draw);
  return () => {
    cancellations++;
  };
}
const fastDraw: number[] = [],
  slowDraw: number[] = [];
const fast = presenter(schedule, (n: number) => fastDraw.push(n));
const slowView = presenter(schedule, (n: number) => slowDraw.push(n));
fast.request(1);
fast.request(2);
slowView.request(7);
slowView.request(8);
check(callbacks.length === 2, "one callback per camera");
callbacks[0]!();
fast.request(3);
slowView.dispose();
callbacks[1]!();
callbacks[2]!();
check(
  fastDraw.join() === "2,3" && slowDraw.length === 0 && cancellations === 1,
  "independent camera disposal",
);
fast.dispose();
check(!fast.request(4), "disposed camera");
check(
  fadeAt(host(0), host(200)).opacity === 1 &&
    fadeAt(host(100), host(200)).opacity === 0.5 &&
    fadeAt(host(200), host(200)).opacity === 0 &&
    !fadeAt(host(200), host(200)).active,
  "finite fade",
);
const world = createTimedWorld(Symbol("resting ink"), sim(10));
const [flightState] = result(
  world.edit((d) => flight(d, Symbol(), constant(0))),
);
result(world.set(flightState, { kind: "emit", grains: [launch(1, 0)] }));
result(world.time.advance(1));
const resting = result(world.read(flightState)),
  revision = world.revision;
const tick = world.time.tick.value;
let draws = 0;
const fade = presenter(schedule, (age: number) => {
  draws++;
  const sample = fadeAt(host(age), host(200));
  if (sample.active) fade.request(age + 1);
});
fade.request(0);
callbacks[3]!();
fade.dispose();
callbacks[4]!();
// Reattach after expiry at rest. No physical step is required.
const reattached = presenter(schedule, (age: number) => {
  draws++;
  check(!fadeAt(host(age), host(200)).active, "expired on reattach");
});
reattached.request(200);
callbacks[5]!();
reattached.dispose();
const prior = surface.read()!;
const abandoned = surface.submit(prior);
let refusedDuringSubmit = false;
try {
  surface.submit(
    new Proxy(prior, {
      get(target, key, receiver) {
        if (key === "view") surface.dispose();
        return Reflect.get(target, key, receiver);
      },
    }),
  );
} catch {
  refusedDuringSubmit = true;
}
check(
  refusedDuringSubmit &&
    !surface.complete(abandoned) &&
    !surface.read() &&
    !pick(100 + slow.point.x * 2000),
  "disposal during projected submission",
);
check(
  draws === 2 &&
    world.time.tick.value === tick &&
    world.revision === revision &&
    result(world.read(flightState)) === resting &&
    !world.time.wake,
  "no leftover draws or simulation steps",
);
result(world.dispose());

// Replacement failure leaves the last uploaded resource usable.
const released: number[] = [];
const cache = retained<symbol, number, number>((n) => {
  released.push(n);
});
const key = Symbol();
check(cache.get(key, 1, () => 10) === 10, "initial resource");
let failed = false;
try {
  cache.get(key, 2, () => {
    throw Error("upload failed");
  });
} catch {
  failed = true;
}
check(
  failed && cache.get(key, 1, () => 99) === 10 && !released.length,
  "failed replacement",
);
cache.dispose();
check(released.join() === "10", "release once");

// A host that fails to schedule must permit the next request to try again.
let failSchedule = true;
const retryDraws: number[] = [];
const retry = presenter(
  (draw) => {
    if (failSchedule) throw Error("host unavailable");
    return schedule(draw);
  },
  (n: number) => retryDraws.push(n),
);
let refused = false;
try {
  retry.request(1);
} catch {
  refused = true;
}
failSchedule = false;
retry.request(2);
callbacks.at(-1)!();
check(refused && retryDraws.join() === "2", "retry failed host schedule");
retry.dispose();

const discarded: number[] = [];
const closing = retained<symbol, number, number>((n) => {
  discarded.push(n);
});
const closingKey = Symbol();
closing.get(closingKey, 1, () => 1);
let closed = false;
try {
  closing.get(closingKey, 2, () => {
    closing.dispose();
    return 2;
  });
} catch {
  closed = true;
}
check(closed && discarded.join() === "1,2", "dispose during resource creation");

let reads = 0;
const borrowedStart = {
  get id() {
    reads++;
    return id;
  },
  at: sim(0),
  point: { frame: "world" as const, x: 0, y: 0 },
};
const captured = samplePosition(borrowedStart, end, sim(5));
borrowedStart.point.x = 100;
check(
  reads === 1 && near(captured.point.x, 0.005),
  "one lifetime reading and detached sample",
);
check(
  samplePosition(start, end, sim(-1)).at.value === 0 &&
    samplePosition(start, end, sim(21)).at.value === 20,
  "no extrapolation",
);
let reversed = false;
try {
  samplePosition(end, start, sim(5));
} catch {
  reversed = true;
}
check(reversed, "reversed committed positions");
const expired = presenter(schedule, (age: number) => {
  if (fadeAt(host(age), host(200)).active)
    throw Error("expired fade scheduled more work");
});
expired.request(200);
const scheduled = callbacks.length;
callbacks.at(-1)!();
check(callbacks.length === scheduled, "expired fade stays quiet");
expired.dispose();
