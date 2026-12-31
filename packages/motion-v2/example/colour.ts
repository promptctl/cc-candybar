import {
  accepted,
  colourRamp,
  colourTransform,
  createTimedWorld,
  linearRGB,
  whole,
  type RGB,
} from "@promptctl/candymotion";
import { result } from "./result.js";

function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw Error(what);
}

function channels(paint: RGB<"srgb-linear" | "srgb">, r: number, g = r, b = r) {
  for (const [actual, expected] of [
    [paint.r, r],
    [paint.g, g],
    [paint.b, b],
  ] as const)
    check(
      Math.abs(actual - expected) < 1e-12,
      `expected ${expected}, got ${actual}`,
    );
}

const black = linearRGB(0, 0, 0);
const white = linearRGB(1, 1, 1);
const scale = (low: number, high: number) =>
  colourRamp({ at: low, colour: black }, { at: high, colour: white });
const gauge = scale(0, 100);
const narrow = scale(0, 50);
const output = colourTransform("srgb");
check(output.space === "srgb", "missing sRGB");
const encode = output.convert;
const quarter = 0.5370987304831942;
const half = 0.7353569830524495;
channels(gauge(25), 0.25);
channels(narrow(25), 0.5);
channels(encode(gauge(25)), quarter);
channels(encode(narrow(25)), half);
channels(encode(linearRGB(0.001, 0.25, 0.5)), 0.01292, quarter, half);
channels(encode(gauge(-2)), 0);
channels(encode(gauge(100)), 1);
channels(gauge(120), 1);
channels(scale(-Number.MAX_VALUE, Number.MAX_VALUE)(0), 0.5);
channels(scale(25, 125)(50), 0.25);
const far = Number.MAX_VALUE;
const extreme = colourRamp(
  { at: 0, colour: linearRGB(0, -far, 1) },
  { at: far, colour: linearRGB(far, far, 1) },
);
check(extreme(Number.MIN_VALUE).r === Number.MIN_VALUE, "tiny weight");
check(extreme(far / 2).g === 0, "opposite channels");
const signed = colourRamp(
  { at: -1, colour: linearRGB(-1, 0, 1) },
  { at: 1, colour: linearRGB(1, 0, 0) },
);
check(signed(2 ** -60).r === 2 ** -60, "signed residual");

// Print progress uses the same operation without a gauge or an instrument.
// Both ends come from one row that the printer lends until the next read.
const ink = { ...black };
const progress = colourRamp(
  {
    at: 0,
    get colour() {
      return Object.assign(ink, linearRGB(1, 0, 0));
    },
  },
  {
    at: 1,
    get colour() {
      return Object.assign(ink, linearRGB(0, 0, 1));
    },
  },
);
Object.assign(ink, white);
channels(progress(0.25), 0.75, 0, 0.25);
channels(progress(0), 1, 0, 0);
channels(progress(1), 0, 0, 1);

function refuses(action: () => unknown) {
  try {
    action();
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) return;
    throw error;
  }
  throw Error("expected refusal");
}
refuses(() => scale(1, 1));
refuses(() => gauge(NaN));
refuses(() => linearRGB(0, Infinity, 0));
const encoded = encode(gauge(25));
refuses(() => {
  // @ts-expect-error An encoded display sample cannot be encoded again.
  encode(encoded);
});
refuses(() => {
  // @ts-expect-error A stop needs linear light.
  colourRamp({ at: 0, colour: encoded }, { at: 1, colour: white });
});

const world = createTimedWorld(Symbol(), { unit: "simulation ms", value: 10 });
const load = result(world.install({ id: Symbol(), initial: 5 }));
const reading = result(world.install({ id: Symbol(), initial: 0 }));
let evaluations = 0;
result(
  world.edit((draft) => {
    draft.evolve(
      [whole(reading, Object.is)],
      {
        initial: 0,
        evolve(prior, x: number) {
          evaluations++;
          return { next: prior, output: [5 * x], needs: [] };
        },
      },
      [0],
      [accepted(load)],
      (x) => x,
    );
  }),
);
result(world.time.advance(1));

function legend() {
  const initial = colourTransform("srgb-linear");
  check(initial.convert, "missing linear output");
  let convert = initial.convert;
  const samples: number[] = [];
  const paints: Array<RGB<"srgb-linear" | "srgb">> = [];
  let retained = black;
  const repaint = () => paints.push(convert(retained));
  const subscription = result(
    world.watch(
      [accepted(reading)],
      (value) => value,
      ({ result: value }) => {
        samples.push(value);
        retained = gauge(value);
        repaint();
      },
    ),
  );
  return {
    samples,
    paints,
    subscription,
    show(space: string) {
      const next = colourTransform(space);
      if (!next.convert) return next.unavailable;
      convert = next.convert;
      repaint();
    },
  };
}

const a = legend(),
  b = legend();
const before = world.revision;
const original = b.paints[0]!;
channels(original, 0.25);
check(
  a.show("film") === "film" && a.paints.length === 1,
  "unsupported conversion",
);
a.show("srgb");
channels(a.paints[1]!, quarter);
a.show("srgb-linear");
channels(a.paints[2]!, 0.25);
a.show("srgb");
result(world.time.advance(360000));
check(
  world.revision === before && !world.time.wake && evaluations === 1,
  "view woke instrument",
);
check(
  result(world.read(reading)) === 25 &&
    b.paints.length === 1 &&
    b.paints[0] === original,
  "peer changed",
);
check(
  a.samples.join() === "25" && b.samples.join() === "25",
  "re-read instrument",
);

result(world.set(load, 10));
result(world.time.advance(1));
channels(a.paints[4]!, half);
channels(b.paints[1]!, 0.5);
check(
  a.paints[4]!.space === "srgb" && b.paints[1]!.space === "srgb-linear",
  "shared transform",
);
b.subscription.unsubscribe();
result(world.set(load, 5));
result(world.time.advance(1));
channels(a.paints[5]!, quarter);
check(
  a.samples.join() === "25,50,25" && b.samples.join() === "25,50",
  "withdrawal",
);
check(!a.subscription.failure && !b.subscription.failure, "reader failure");
result(world.dispose());
