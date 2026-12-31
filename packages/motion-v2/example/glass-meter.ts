import {
  accepted,
  createTimedWorld,
  incidentLight,
  materialFrame,
  perspective,
  Region,
  sampleField,
  type IncidentLight,
  type Placement,
  type Quantity,
} from "@promptctl/candymotion";
import {
  clear,
  amber,
  blue,
  recordRows,
  packedRows,
  captureBands,
} from "./filter-bands.js";
import { step } from "./drive.js";
import { pane } from "./glasswing-pane.js";
import { throughGlass, place, type Caster } from "./glass-path.js";
import { closeTo } from "./light-probe.js";
import { result } from "./result.js";
import { tick } from "./source-field.js";
import { stencil } from "./stencil.js";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

const half = Math.LN2 / 0.01;
const rates = { [clear]: 0, [amber]: half, [blue]: 2 * half };
class Glass {
  get [clear]() {
    return 0;
  }
  get [amber]() {
    return half;
  }
  get [blue]() {
    return 2 * half;
  }
}
const tint = captureBands(recordRows(new Glass()));
const decorated = {
  ...rates,
  get paint(): never {
    throw Error("coating read a display property");
  },
};
const printed = captureBands(recordRows(decorated));
// A provider may enumerate the same bands in a different order from storage.
const storage = Object.assign([blue, clear, amber] as const, {
  *[Symbol.iterator]() {
    yield clear;
    yield amber;
    yield blue;
  },
});
const darker = captureBands(
  packedRows(storage, {
    [clear]: 0,
    [amber]: 2 * half,
    [blue]: 4 * half,
  }),
);
const screen = Symbol("brass");
const a = Symbol("glass"),
  b = Symbol("glass");
function lamp(normalAtSixCm: number) {
  return {
    id: Symbol("aperture"),
    intensity: { unit: "W/sr" as const, value: normalAtSixCm * 0.06 ** 2 },
  };
}
const source = lamp(8),
  other = lamp(4),
  adjacent = lamp(8);
const frame = Symbol("pane");
const { shape, at } = pane(frame);
const map = materialFrame(at(0, 0), 0.01);
const sheet = stencil(a, shape, at(0, 0), 0.01);
function strip(id: symbol, left: number, right: number) {
  const region = new Region(frame, [
    [at(left, 0), at(right, 0), at(right, 4), at(left, 4)],
  ]);
  return stencil(id, region, at(0, 0), 0.01);
}
const left = strip(a, 0, 1),
  right = strip(b, 3, 4);
const insert = strip(b, 1.5, 2.5);
const front = strip(screen, -0.75, -0.5),
  back = strip(screen, 4.5, 4.75);

function illumination(
  pose: Placement,
  from = -1,
  to = 5,
  emitter = source,
  when = tick(0),
) {
  const position = map.world(at(from, 2), pose);
  const receiver = map.world(at(to, 2), pose);
  const field = incidentLight({ kind: "point", ...emitter, at: position });
  return sampleField(field, receiver, when);
}

function gauge(light: IncidentLight, casters: readonly Caster[]) {
  const [reading, ...more] = throughGlass(light, casters);
  check(reading && !more.length, "expected one gauge beam");
  return reading;
}
type Reading = ReturnType<typeof gauge>;
function expect(
  reading: Reading,
  levels: readonly [number, number, number],
  ...order: symbol[]
) {
  check(
    reading.hits.length === order.length &&
      reading.hits.every((hit, i) => hit.caster === order[i]),
    "lost travel order",
  );
  for (const [i, band] of reading.bands.entries()) {
    check(band.emerging.unit === "W/m²", "wrong band unit");
    closeTo(band.emerging.value, levels[i]!, 1e-11);
  }
}

const pose = { x: 0, y: 0, angle: 0 };
for (const placed of [pose, { x: 2 ** 56, y: 2 ** 56, angle: 0.3 }]) {
  const glass = place(sheet, placed, tint);
  const layer = place(insert, placed, darker);
  const stripLight = sampleField(
    incidentLight({
      kind: "strip",
      id: Symbol("two apertures"),
      apertures: [
        {
          ...source,
          at: map.world(at(-1, 2), placed),
        },
        {
          id: other.id,
          at: map.world(at(2, 2), placed),
          intensity: { unit: "W/sr", value: 8 * 0.03 ** 2 },
        },
      ],
    }),
    map.world(at(5, 2), placed),
    tick(0),
  );
  const pair = throughGlass(stripLight, [glass]);
  check(pair.length === 2, "lost aperture");
  for (const reading of pair) {
    const { path } = reading;
    check(path.kind === "finite", "expected aperture");
    if (path.aperture === source.id) expect(reading, [8, 2, 0.5], a, a);
    else expect(reading, [8, 4, 2], a);
  }
  for (const reverse of [false, true]) {
    const light = reverse ? illumination(placed, 5, -1) : illumination(placed);
    expect(gauge(light, [place(left, placed, tint)]), [8, 4, 2], a);
    const double = gauge(light, [glass]);
    expect(double, [8, 2, 0.5], a, a);
    for (const hit of double.hits) {
      closeTo(hit.span.length, 1, 1e-12);
      closeTo(hit.distance.value, 0.01, 1e-14);
    }
    expect(
      gauge(light, [place(right, placed, printed), place(left, placed, tint)]),
      [8, 2, 0.5],
      ...(reverse ? [b, a] : [a, b]),
    );
    for (const layers of [
      [layer, glass],
      [glass, layer],
    ]) {
      const interleaved = gauge(light, layers);
      expect(interleaved, [8, 0.5, 0.03125], a, b, a);
      const steps = interleaved.bands[1]!.steps;
      for (const [i, value] of [4, 1, 0.5].entries())
        closeTo(steps[i]!.emerging.value, value, 1e-12);
    }
    for (const blade of [front, back]) {
      const blocked = gauge(light, [glass, place(blade, placed, "opaque")]);
      const first = (blade === front) !== reverse;
      expect(blocked, [0, 0, 0], ...(first ? [screen, a, a] : [a, a, screen]));
      closeTo(blocked.bands[1]!.steps[0]!.emerging.value, first ? 0 : 4, 1e-12);
    }
  }
}

function refuses(run: () => unknown) {
  try {
    run();
  } catch (e) {
    if (e instanceof RangeError) return;
    throw e;
  }
  throw Error("invalid filter accepted");
}
refuses(() => captureBands(recordRows({ ...rates, [amber]: -1 })));
for (const value of [null, false, "2"]) {
  const invalid = { ...rates, [amber]: value };
  refuses(() => captureBands(Reflect.apply(recordRows, undefined, [invalid])));
  refuses(() =>
    captureBands(Reflect.apply(packedRows, undefined, [storage, invalid])),
  );
}
const first = place(left, pose, tint);
refuses(() => gauge(illumination(pose), [first, first]));
// The identical brass outline can carry a glass prescription instead.
expect(
  gauge(illumination(pose), [place(front, pose, tint)]),
  [8, 8 * 2 ** -0.25, 8 * 2 ** -0.5],
  screen,
);

// The same brass blade has independent visibility in two cameras.
const px = (value: number): Quantity<"px"> => ({ unit: "px", value });
const view = { width: px(200), height: px(120), focalLength: px(100) };
const world = createTimedWorld(Symbol(), step);
const show = result(world.install({ id: Symbol("show in A"), initial: true }));
const casting = result(world.install({ id: screen, initial: true }));
const primary = result(
  world.install({ id: Symbol("primary selected"), initial: true }),
);
const start = result(world.install({ id: Symbol("origin"), initial: -1 }));
const observations: Reading[] = [];
const glass = place(sheet, pose, tint);
const opaque = place(front, pose, "opaque");
// Count physical paths and nonempty interior intervals, once for all bands.
const work = { casts: 0, spans: 0 };
function counted(cast: Caster): Caster {
  return (from, to) => {
    const layer = cast(from, to);
    work.casts++;
    work.spans += layer.hits.length;
    return layer;
  };
}
const paneCast = counted(glass),
  bladeCast = counted(opaque);
const meter = result(
  world.watch(
    [accepted(casting), accepted(primary), accepted(start)],
    (casts, useMain, x) => ({ casts, emitter: useMain ? source : other, x }),
    ({ result: { casts, emitter, x }, tick: when }) =>
      observations.push(
        gauge(
          illumination(pose, x, 5, emitter, when),
          casts ? [bladeCast, paneCast] : [paneCast],
        ),
      ),
  ),
);
const adjacentStart = result(world.install({ id: adjacent.id, initial: -1 }));
const nearby: Reading[] = [];
const neighbour = result(
  world.watch(
    [accepted(adjacentStart)],
    (x) => x,
    ({ result: x, tick: when }) =>
      nearby.push(gauge(illumination(pose, x, 5, adjacent, when), [glass])),
  ),
);
function expectWork(casts: number, spans: number, main: number, peer: number) {
  check(
    work.casts === casts &&
      work.spans === spans &&
      observations.length === main &&
      nearby.length === peer,
    "unexpected optical work",
  );
}
const mark = map.world(at(-0.625, 2), pose);
const eyeA = perspective(Symbol("A"), [0, 0, 0], view);
const eyeB = perspective(Symbol("B"), [1, 0, 0], view);
const location = [mark.x, mark.y, 4] as const;
const drawn: Array<number | undefined> = [];
const camera = result(
  world.watch(
    [accepted(show)],
    (visible) => (visible ? eyeA.project(location)?.x : undefined),
    ({ result: x }) => drawn.push(x),
  ),
);
const fixed = eyeB.project(location)!.x;
expect(observations[0]!, [0, 0, 0], screen, a, a);
result(world.set(show, false));
check(
  drawn.length === 2 &&
    drawn[0] !== undefined &&
    drawn[1] === undefined &&
    eyeB.project(location)?.x === fixed,
  "view changed casting",
);
expectWork(2, 3, 1, 1);
expect(nearby[0]!, [8, 2, 0.5], a, a);
result(world.set(casting, false));
expect(observations[1]!, [8, 2, 0.5], a, a);
result(world.set(primary, false));
check(observations[2]?.source === other.id, "wrong source");
expect(observations[2]!, [4, 1, 0.25], a, a);
expectWork(4, 7, 3, 1);
const quiet = world.time.advance(360_000);
check(
  quiet.accepted && !quiet.transfers.length && !world.time.wake,
  "light work in quiet gap",
);
expectWork(4, 7, 3, 1);
result(world.set(start, 2));
// At unchanged intensity, half the distance gives four times the entry power.
expect(observations[3]!, [16, 8, 4], a);
expectWork(5, 8, 4, 1);
check(
  observations[3]!.when.value === 360_000 && observations[2]!.when.value === 0,
  "lost observation time",
);
result(world.set(adjacentStart, 2));
expect(nearby[1]!, [32, 16, 8], a);
expectWork(5, 8, 4, 2);
check(
  !world.time.wake && !meter.failure && !camera.failure && !neighbour.failure,
  "unrelated physical work or failed observation",
);
result(world.dispose());
expect(observations[0]!, [0, 0, 0], screen, a, a);
