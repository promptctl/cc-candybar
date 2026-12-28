import {
  createWorld,
  type Attribute,
  type Field,
  type Operation,
  type Outcome,
  type Point,
  type Quantity,
  type Receiver,
  type Selection,
} from "@promptctl/candymotion";

function value<T>(result: Outcome<T>) {
  if (!result.accepted) throw Error(result.cause);
  return result.result;
}
function quantity<U extends string>(unit: U, value: number): Quantity<U> {
  return { unit, value };
}
const scope = Symbol("lab"),
  world = createWorld(scope);
const at = (x: number): Point<"world"> => ({ frame: "world", x, y: 2 });
const tick = (n: number) => quantity("simulation tick", n);
const time = (n: number) => quantity("presentation ms", n);
const fade: Operation<Quantity<"presentation ms">, number> = (instant) =>
  1 - instant.value / 200;
for (const ms of [
  [0, 100, 200],
  [200, 100, 0],
]) {
  const samples = ms.map((t) => fade(time(t)));
  if (samples.join() !== (ms[0] === 0 ? "1,0.5,0" : "0,0.5,1"))
    throw Error("presentation time");
}

type Speed = Quantity<"m/s">;
type Air = Field<"world", Speed>;
type Impulse = Quantity<"N s">;
const speed = (n: number) => quantity("m/s", n);
const analytic: Air = { sample: () => speed(4) };
function sampled(packed: Float64Array): Air {
  return {
    sample(point) {
      const x = packed[point.x];
      if (x === undefined) throw RangeError("outside wind field");
      return speed(x);
    },
  };
}
const drag: Operation<
  {
    motion: { position: Point<"world">; velocity: Speed };
    wind: Air;
    time: Quantity<"simulation tick">;
    duration: Quantity<"simulation s">;
  },
  Impulse
> = ({ motion, wind, time, duration }) => {
  const relative =
    wind.sample(motion.position, time).value - motion.velocity.value;
  return quantity("N s", relative * duration.value);
};
// These fixtures are immutable. Providers keep their own private backing data.
function source<T>(initial: T) {
  return { id: Symbol(), initial, capture: (value: T) => value };
}
const slow = { position: at(0), velocity: speed(0) },
  fast = { position: at(1), velocity: speed(6) };
const duration = quantity("simulation s", 0.1);
const baseline = { motion: slow, wind: analytic, time: tick(0), duration };
if (
  drag(baseline).value !== 0.4 ||
  drag({ ...baseline, motion: fast }).value !== -0.2
)
  throw Error("direct drag");
const flow = value(
  world.edit((d) => {
    const wind = d.install(source(analytic)),
      time = d.install(source(tick(0)));
    const shared = { wind, time, duration: d.install(source(duration)) };
    const dust = d.bind(Symbol("dust"), drag, {
      ...shared,
      motion: d.install(source(slow)),
    });
    const ember = d.bind(Symbol("ember"), drag, {
      ...shared,
      motion: d.install(source(fast)),
    });
    return { wind, time, dust, ember };
  }),
);
function impulses(x: number, y: number) {
  const before = world.revision;
  const a = world.evaluate(flow.dust),
    b = world.evaluate(flow.ember);
  if (
    !a.accepted ||
    !b.accepted ||
    a.result.value !== x ||
    b.result.value !== y ||
    a.revision !== before ||
    b.revision !== before ||
    world.revision !== before
  )
    throw Error("bound drag");
  return quantity("N s", -(a.result.value + b.result.value));
}
const receiving: Air & Receiver<Impulse> = {
  ...analytic,
  receive: (amount) => ({ amount }),
};
if (receiving.receive(impulses(0.4, -0.2)).amount.value !== -0.2)
  throw Error("reaction");
value(world.set(flow.wind, sampled(new Float64Array([4, 4]))));
impulses(0.4, -0.2);
value(world.set(flow.wind, sampled(new Float64Array([4, 6]))));
impulses(0.4, 0);
value(world.set(flow.wind, { sample: (_, t) => speed(t.value) }));
for (const instant of [4, 6, 4]) {
  value(world.set(flow.time, tick(instant)));
  if (value(world.evaluate(flow.dust)).value !== instant * duration.value)
    throw Error("field time");
}
if (world.withdraw(flow.wind).accepted) throw Error("lost a required input");
if (createWorld(scope).evaluate(flow.ember).accepted)
  throw Error("foreign calculation");
value(
  world.edit((d) => {
    d.withdraw(flow.wind);
    d.withdraw(flow.dust);
    d.withdraw(flow.ember);
    return {};
  }),
);
if (world.evaluate(flow.dust).accepted) throw Error("stale query");

// A second author supplies projected geometry. The light source can change independently.
const plate = (area: number) => ({
  at: at(7),
  projectedArea: quantity("m²", area),
});
const light = (n: number) => quantity("W/m²", n);
const pressure: Operation<
  {
    surface: ReturnType<typeof plate>;
    intensity: ReturnType<typeof light>;
  },
  { at: Point<"world">; x: Quantity<"N">; y: Quantity<"N"> }
> = ({ surface, intensity }) => ({
  at: surface.at,
  x: quantity("N", (surface.projectedArea.value * intensity.value) / 299792458),
  y: quantity("N", 0),
});
const surface = value(world.install(source(plate(1))));
const intensity = value(world.install(source(light(599584916))));
const { load } = value(
  world.edit((d) => ({
    load: d.bind(Symbol(), pressure, { surface, intensity }),
  })),
);
function force(expected: number) {
  const result = value(world.evaluate(load));
  if (
    result.at.x !== 7 ||
    result.at.y !== 2 ||
    result.x.value !== expected ||
    result.y.value !== 0
  )
    throw Error("load at projected surface");
}
force(2);
value(world.set(surface, plate(2)));
force(4);
value(world.set(intensity, light(0)));
force(0);

// One borrowed batch per attribute. The reduction needs no per-face object.
const panel = Symbol("panel");
const faces: Selection<typeof panel, "face"> = {
  representation: panel,
  domain: "face",
};
let reads = 0;
function attribute(
  packed: Float64Array,
): Attribute<typeof faces, Float64Array> {
  return {
    ...faces,
    read: () => {
      reads++;
      return packed;
    },
  };
}
const storage = new Float64Array([0, 4, 6, 2, 0]);
const area = attribute(storage.subarray(1, 4));
const mask = attribute(new Float64Array([1, 0, 0.5]));
const covered: Operation<
  { selection: typeof faces; areas: typeof area; coverage: typeof mask },
  number
> = ({ selection, areas, coverage }) => {
  const values = areas.read(selection),
    visible = coverage.read(selection);
  let total = 0;
  for (let i = 0; i < values.length; i++) {
    const amount = values[i],
      fraction = visible[i];
    if (amount === undefined || fraction === undefined)
      throw Error("incomplete coverage");
    total += amount * fraction;
  }
  return total;
};
if (
  area.read(faces).buffer !== storage.buffer ||
  covered({ selection: faces, areas: area, coverage: mask }) !== 5
)
  throw Error("direct area");
const projected = value(
  world.edit((d) => {
    const coverage = d.install(source(mask));
    const result = d.bind(Symbol(), covered, {
      selection: d.install(source(faces)),
      areas: d.install(source(area)),
      coverage,
    });
    return { result, coverage };
  }),
);
function measure(expected: number) {
  const before = world.revision,
    count = reads;
  if (
    value(world.evaluate(projected.result)) !== expected ||
    world.revision !== before ||
    reads !== count + 2
  )
    throw Error("bulk evaluation");
}
measure(5);
value(world.set(projected.coverage, attribute(new Float64Array([0, 1, 1]))));
measure(8);

function controls(d: Parameters<Parameters<typeof world.edit>[0]>[0]) {
  const sample: Operation<Air["sample"], Speed> = (f) => f(at(0), tick(0));
  // @ts-expect-error A field record cannot supply the operation's call signature.
  d.bind(Symbol(), sample, {});
  // @ts-expect-error Prescribed wind receives no momentum.
  analytic.receive(quantity("N s", 1));
  // @ts-expect-error An impulse receiver cannot take a force.
  receiving.receive(quantity("N", 1));
  // @ts-expect-error A simulation tick is not elapsed presentation time.
  fade(tick(100));
  // @ts-expect-error An artwork coordinate requires a mapping first.
  analytic.sample({ frame: "screen", x: 0, y: 0 }, tick(0));
  const position = d.install(source({ at: at(0) }));
  // @ts-expect-error A point alone has no projected area.
  d.bind(Symbol(), pressure, { surface: position, intensity });
  const corners = d.install(source({ ...mask, domain: "corner" as const }));
  const selection = d.install(source(faces)),
    areas = d.install(source(area));
  // @ts-expect-error Only a face attribute supplies these fractions.
  d.bind(Symbol(), covered, { selection, areas, coverage: corners });
}

const another = createWorld(scope);
const foreign = value(another.install(source(light(1))));
for (const stale of [foreign, intensity]) {
  if (stale === intensity) {
    value(
      world.edit((d) => {
        d.withdraw(load);
        d.withdraw(intensity);
        return {};
      }),
    );
  }
  const before = world.revision;
  const attempt = world.edit((d) => ({
    invalid: d.bind(Symbol(), pressure, { surface, intensity: stale }),
  }));
  if (attempt.accepted || attempt.target !== stale || world.revision !== before)
    throw Error("invalid input admitted");
}

const gain = Symbol("gain");
type Scaled = { 0: number; 1: number; scale: number; [gain]: number };
const scaled: Operation<Scaled, number> = (p) =>
  p[0] * p[1] * p.scale * p[gain];
const pair = value(
  world.edit((d) => {
    const width = d.install(source(3)),
      height = d.install(source(4));
    const scale = d.install(source(2)),
      adjustment = d.install(source(1));
    const args = Object.assign([width, height] as const, {
      scale,
      [gain]: adjustment,
    });
    return { scale, adjustment, query: d.bind(Symbol(), scaled, args) };
  }),
);
if (
  value(world.evaluate(pair.query)) !== 24 ||
  world.withdraw(pair.scale).accepted ||
  world.withdraw(pair.adjustment).accepted
)
  throw Error("missing named tuple values");
value(world.set(pair.adjustment, 2));
if (value(world.evaluate(pair.query)) !== 48) throw Error("lost symbol input");
