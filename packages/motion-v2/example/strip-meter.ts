import {
  accepted,
  createTimedWorld,
  incidentLight,
  materialFrame,
  parallelFan,
  rayToSquare,
  Region,
  sampleField,
  sumIrradiance,
  type Aperture,
  type IncidentLight,
  type Point,
} from "@promptctl/candymotion";
import {
  throughShutter,
  aligned,
  readMeter,
  type ScreenedLight,
} from "./shutter.js";
import { stencil } from "./stencil.js";
import { point, tick } from "./source-field.js";
import { closeTo } from "./light-probe.js";
import { result } from "./result.js";
import { step } from "./drive.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const strip = Symbol("strip");
const top = Symbol("end"),
  bottom = Symbol("end");
const shutter = Symbol("shutter");
const frame = Symbol("board");
const local = (x: number, y: number): Point<typeof frame> => ({ frame, x, y });
const layout = materialFrame(local(0, 0), 1);
const wide = { forward: [1, 0], minimum: 0.7 } as const;
const aimed = { forward: [4, -3], minimum: 0.5 } as const;
const now = tick(7);
function blade(left: number, right: number, low: number, high: number) {
  const region = new Region(frame, [
    [
      local(left, low),
      local(right, low),
      local(right, high),
      local(left, high),
    ],
  ]);
  return stencil(shutter, region, local(0, 0), 1);
}
const up = blade(0.49, 0.51, 0.25, 0.5);
const down = blade(0.49, 0.51, -0.5, -0.25);
const both = blade(0.49, 0.51, -0.5, 0.5);
const beyond = blade(1.01, 1.02, -0.5, 0.5);
const face = [-1, 0] as const;

function expect(reading: ScreenedLight, value: number, ...ends: symbol[]) {
  const actual = readMeter(reading, face);
  check(actual.unit === "W/m²", "meter units");
  closeTo(actual.value, value, 1e-12);
  const visible = aligned(reading);
  check(
    visible.length === ends.length && ends.every((id) => visible.includes(id)),
    "wrong surviving aperture",
  );
}
const watts = (value: number) => ({ unit: "W/sr" as const, value });

// The two dim paths together add one representable step to the bright path.
const end = (value: number) => ({
  id: Symbol("end"),
  at: point(0, 0),
  intensity: watts(value),
});
const a = end(2 ** 54),
  b = end(2),
  c = end(2);
for (const apertures of [
  [a, b, c],
  [c, b, a],
] as const) {
  const light = incidentLight({ kind: "strip", id: strip, apertures });
  const sample = sampleField(light, point(1, 0), now);
  const clear = throughShutter(sample, () => undefined);
  expect(clear, 2 ** 54 + 4, a.id, b.id, c.id);
}

function* borrowed() {
  const row = { unit: "W/m²" as const, value: 3 };
  yield row;
  row.value = 2;
  yield row;
}
check(sumIrradiance(borrowed()).value === 5, "lost borrowed measurement");
const max = { unit: "W/m²" as const, value: Number.MAX_VALUE };
for (const read of [
  () => sumIrradiance([max, max]),
  () => sumIrradiance([{ unit: "W/m²", value: -1 }]),
  // @ts-expect-error Intensity has to become irradiance before addition.
  () => sumIrradiance([watts(1)]),
]) {
  let failed = false;
  try {
    read();
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof TypeError))
      throw error;
    failed = true;
  }
  check(failed, "invalid power accepted");
}

for (const offset of [0, 2 ** 56]) {
  const pose = { x: offset, y: offset, angle: 0 };
  const at = (x: number, y: number) => layout.world(local(x, y), pose);
  const receiver = at(1, 0);
  function measure(
    source: IncidentLight,
    obstacle?: ReturnType<typeof blade>,
    opening: Parameters<typeof throughShutter>[2] = wide,
  ) {
    const result = throughShutter(
      source,
      (start, end) => {
        const crossing = obstacle?.(pose, start, end);
        return crossing?.spans.length ? crossing.caster : undefined;
      },
      opening,
    );
    check(
      result.source === source.source && result.when.value === now.value,
      "wrong light or tick",
    );
    return result;
  }
  function lamp(height: number) {
    return sampleField(
      incidentLight({
        kind: "strip",
        id: strip,
        apertures: [
          { id: top, at: at(0, height), intensity: watts(4) },
          { id: bottom, at: at(0, -height), intensity: watts(4) },
        ],
      }),
      receiver,
      now,
    );
  }
  const light = lamp(0.75);
  expect(measure(light), 4.096, top, bottom);
  const covered = measure(light, up);
  expect(covered, 2.048, bottom);
  check(
    covered.rays[0]?.blockedBy === shutter && covered.rays[0].admitted,
    "lost the caster",
  );
  expect(measure(light, down), 2.048, top);
  expect(measure(light, both), 0);
  expect(measure(light, beyond), 4.096, top, bottom);
  expect(measure(light, up, { ...wide, minimum: -0.5 }), 2.048, bottom);
  expect(measure(light, undefined, aimed), 2.048, top);
  expect(measure(light, up, aimed), 0);
  expect(measure(light, down, aimed), 2.048, top);
  expect(measure(lamp(0.25), up), 8 / (1 + 0.25 ** 2) ** 1.5, top, bottom);
  const centre = sampleField(
    incidentLight({
      kind: "point",
      id: strip,
      at: at(0, 0),
      intensity: watts(8),
    }),
    receiver,
    now,
  );
  expect(measure(centre, up), 8, strip);

  const reference = {
    kind: "parallel",
    id: strip,
    direction: [3, 0],
    normal: { unit: "W/m²", value: 8 },
    get at(): never {
      throw Error("invented a parallel origin");
    },
  } as const;
  const parallel = sampleField(incidentLight(reference), receiver, now);
  expect(measure(parallel, both), 0);
  expect(measure(parallel, blade(1, 1.1, -0.5, 0.5)), 8);
  expect(measure(parallel, beyond), 8);
  expect(measure(parallel, blade(-1.5, -1.1, -0.5, 0.5)), 8);

  // The long edge is parallel to (4,3). Only a tilt towards the
  // material should make this parallel beam hit the wedge.
  const wedge = stencil(
    shutter,
    new Region(frame, [[local(0.25, 0.1875), local(1, 0.75), local(1, 0)]]),
    local(0, 0),
    1,
  );
  for (const y of [3 - 2 ** -51, 3, 3 + 2 ** -51]) {
    const beam = sampleField(
      incidentLight({
        kind: "parallel",
        id: strip,
        direction: [-4, -y],
        normal: { unit: "W/m²", value: 8 },
      }),
      at(0, 0),
      now,
    );
    const result = measure(beam, wedge, { forward: [-4, -3], minimum: 0.9 });
    const ray = result.rays[0]!;
    check(
      ray.admitted && ray.blockedBy === (y < 3 ? shutter : undefined),
      "grazing direction changed",
    );
    closeTo(readMeter(result, [4, 3]).value, y < 3 ? 0 : 8, 1e-12);
  }
  for (const direction of [
    [4, 3],
    [4 * Number.MIN_VALUE, 3 * Number.MIN_VALUE],
    [-3, 4],
  ] as const) {
    const end = rayToSquare(at(0, 0), direction, { unit: "m", value: 2 });
    const p = layout.fromWorld(end, pose);
    check(
      direction[0] > 0 ? p.x === 2 && p.y === 1.5 : p.x === -1.5 && p.y === 2,
      "wrong boundary of work area",
    );
  }

  // A finite fan uses the same angular decision and a strict outer edge.
  const fan = parallelFan(
    { at: at(0, 0), forward: wide.forward },
    wide.minimum,
    { unit: "m", value: 1 },
    { unit: "m/s", value: 2 },
  );
  check(
    sampleField(fan, at(0.5, 0), now)?.xPerSecond === 2 &&
      !sampleField(fan, receiver, now),
    "translated finite reach",
  );
}

for (const idle of [0, 32, 64]) {
  const rows = new Float64Array(idle + 2);
  rows[0] = -0.75;
  rows[idle + 1] = 0.75;
  const cursor = { frame: "world" as const, x: 0, y: 0 };
  let visits = 0;
  const select = (id: symbol, slot: number): Aperture => ({
    id,
    intensity: watts(4),
    get at() {
      visits++;
      cursor.y = rows[slot]!;
      return cursor;
    },
  });
  const lamp = incidentLight({
    kind: "strip",
    id: strip,
    apertures: [select(bottom, 0), select(top, idle + 1)],
  });
  rows.fill(NaN);
  cursor.y = NaN;
  const world = createTimedWorld(Symbol(), step);
  const high = result(world.install({ id: shutter, initial: true }));
  const show = result(world.install({ id: Symbol("view"), initial: true }));
  let casts = 0;
  const seen: ScreenedLight[] = [];
  const gauge = result(
    world.watch(
      [accepted(high)],
      (v) => v,
      ({ result: upper, tick }) => {
        const sample = sampleField(lamp, point(1, 0), tick);
        seen.push(
          throughShutter(
            sample,
            (from, to) => {
              casts++;
              const path = (upper ? up : down)(
                { x: 0, y: 0, angle: 0 },
                from,
                to,
              );
              return path.spans.length ? path.caster : undefined;
            },
            wide,
          ),
        );
      },
    ),
  );
  result(world.set(high, false));
  result(world.set(high, false));
  const draws: boolean[] = [];
  const view = result(
    world.watch(
      [accepted(show)],
      (v) => v,
      ({ result: visible }) => draws.push(visible),
    ),
  );
  result(world.set(show, false));
  const quiet = world.time.advance(360_000);
  check(
    quiet.accepted &&
      !quiet.transfers.length &&
      !world.time.wake &&
      !view.failure &&
      !gauge.failure &&
      draws.join() === "true,false",
    "camera triggered work",
  );
  check(
    visits === 2 && casts === 4 && seen.length === 2,
    "work followed provider size or view",
  );
  expect(seen[0]!, 2.048, bottom);
  expect(seen[1]!, 2.048, top);
  result(world.dispose());
}
