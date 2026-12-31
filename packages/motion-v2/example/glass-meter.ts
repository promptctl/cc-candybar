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
  bands,
  recordRows,
  packedRows,
  captureBands,
} from "./filter-bands.js";
import { step } from "./drive.js";
import { pane } from "./glasswing-pane.js";
import { crossings, passage, place, type Caster } from "./glass-path.js";
import { closeTo } from "./light-probe.js";
import { result } from "./result.js";
import { tick } from "./source-field.js";
import { stencil } from "./stencil.js";

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason);
}

const half = Math.LN2 / 0.01;
const rates = { [clear]: 0, [amber]: half, [blue]: 2 * half };
const tint = captureBands(recordRows(rates));
const darker = captureBands(
  packedRows([blue, clear, amber], {
    [clear]: 0,
    [amber]: 2 * half,
    [blue]: 4 * half,
  }),
);
const screen = Symbol("brass");
const a = Symbol("glass"),
  b = Symbol("glass");
const source = Symbol("aperture"),
  other = Symbol("aperture");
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

function illumination(pose: Placement, from = -1, to = 5, id = source) {
  const position = map.world(at(from, 2), pose);
  const receiver = map.world(at(to, 2), pose);
  const power = id === source ? 8 : 4;
  const field = incidentLight({
    kind: "point",
    id,
    at: position,
    intensity: { unit: "W/sr", value: power * 0.06 ** 2 },
  });
  return sampleField(field, receiver, tick(0));
}

function readPath(
  light: IncidentLight,
  path: IncidentLight["paths"][number],
  casters: Iterable<Caster>,
) {
  const hits = crossings(path, light.at, casters);
  const readings = bands.map((band) => passage(path.normal, hits, band));
  return { source: light.source, path, hits, bands: readings };
}
function gauge(light: IncidentLight, casters: Iterable<Caster>) {
  check(light.paths.length === 1, "expected one gauge beam");
  return readPath(light, light.paths[0]!, casters);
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
          id: source,
          at: map.world(at(-1, 2), placed),
          intensity: { unit: "W/sr", value: 8 * 0.06 ** 2 },
        },
        {
          id: other,
          at: map.world(at(2, 2), placed),
          intensity: { unit: "W/sr", value: 8 * 0.03 ** 2 },
        },
      ],
    }),
    map.world(at(5, 2), placed),
    tick(0),
  );
  for (const path of stripLight.paths) {
    check(path.kind === "finite", "lost aperture");
    const reading = readPath(stripLight, path, [glass]);
    if (path.aperture === source) expect(reading, [8, 2, 0.5], a, a);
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
      gauge(light, [place(right, placed, tint), place(left, placed, tint)]),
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
const primary = result(world.install({ id: source, initial: true }));
const start = result(world.install({ id: Symbol("origin"), initial: -1 }));
const observations: Reading[] = [];
const glass = place(sheet, pose, tint);
const opaque = place(front, pose, "opaque");
let tests = 0;
const counted =
  (cast: Caster): Caster =>
  (from, to) => {
    tests++;
    return cast(from, to);
  };
const meter = result(
  world.watch(
    [accepted(casting), accepted(primary), accepted(start)],
    (casts, useMain, x) =>
      gauge(
        illumination(pose, x, 5, useMain ? source : other),
        casts ? [counted(opaque), counted(glass)] : [counted(glass)],
      ),
    ({ result: r }) => observations.push(r),
  ),
);
const stable = result(
  world.install({ id: Symbol("neighbour"), initial: true }),
);
let adjacent = 0;
const neighbour = result(
  world.watch(
    [accepted(stable)],
    () => gauge(illumination(pose), [glass]),
    ({ result: r }) => {
      adjacent++;
      expect(r, [8, 2, 0.5], a, a);
    },
  ),
);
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
    eyeB.project(location)?.x === fixed &&
    observations.length === 1 &&
    tests === 2,
  "view changed casting",
);
result(world.set(casting, false));
expect(observations[1]!, [8, 2, 0.5], a, a);
result(world.set(primary, false));
check(observations[2]?.source === other, "wrong source");
expect(observations[2]!, [4, 1, 0.25], a, a);
result(world.set(start, 2));
// At unchanged intensity, half the distance gives four times the entry power.
expect(observations[3]!, [16, 8, 4], a);
const quiet = world.time.advance(360_000);
check(
  quiet.accepted &&
    !quiet.transfers.length &&
    !world.time.wake &&
    !meter.failure &&
    !camera.failure &&
    !neighbour.failure &&
    adjacent === 1 &&
    Number(tests) === 5 &&
    Number(observations.length) === 4,
  "unrelated optical work",
);
result(world.dispose());
