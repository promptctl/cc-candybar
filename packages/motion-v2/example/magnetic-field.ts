import {
  captureTick,
  createTimedWorld,
  grains,
  PackedGrains,
  placedVectorField,
  sampleField,
  type Field,
  type GrainRows,
  type Point,
  type Quantity,
  type Tick,
  type WorldVector,
} from "@promptctl/candymotion";
import { result } from "./result.js";

const stage = Symbol("Magnetic meters");
const winding = Symbol("Coil metres");
export const probeStep = { unit: "simulation ms", value: 10 } as const;
export const probePoint = (x: number, y: number): Point<"world"> =>
  Object.freeze({ frame: "world", x, y });

type Flux = WorldVector<"T">;
export type MagneticField = Field<Flux | undefined>;
const tesla = (value: number): Quantity<"T"> =>
  Object.freeze({ unit: "T", value });

export function coilField(
  { at, angle }: { at: Point<"world">; angle: number },
  { unit, value }: Quantity<"A">,
): MagneticField {
  if (unit !== "A" || !Number.isFinite(value))
    throw RangeError("expected a finite current in amperes");
  const drive = value / 2;
  return placedVectorField(
    { frame: winding, origin: at, angle },
    "T",
    ({ frame, x, y }) => ({
      frame,
      x: tesla(drive * (0.2 + 0.4 * x)),
      y: tesla(-drive * 0.4 * y),
    }),
  );
}
const uniformFlux: Flux = Object.freeze({
  frame: "world",
  x: tesla(0.125),
  y: tesla(-0.25),
});
const uniform: MagneticField = Object.freeze({ sample: () => uniformFlux });

export function measureFlux({
  field,
  at,
  when,
}: {
  readonly field: MagneticField;
  readonly at: Point<"world"> | undefined;
  readonly when: Tick;
}) {
  if (!at) return;
  const reading = sampleField(field, at, when);
  if (reading === undefined) return;
  const { unit: horizontal, value: x } = reading.x;
  const { unit: vertical, value: y } = reading.y;
  if (
    reading.frame !== "world" ||
    horizontal !== "T" ||
    vertical !== "T" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  )
    throw RangeError("expected a finite world vector in tesla");
  return Object.freeze({
    x,
    y,
    magnitude: Math.hypot(x, y),
    bearing: x === 0 && y === 0 ? undefined : Math.atan2(y, x),
  });
}

interface Arrangement {
  readonly kind: "coil" | "uniform";
  readonly current: number;
  readonly origin: Point<"world">;
  readonly angle: number;
  readonly fixed: Point<"world">;
  readonly traveller: Point<"world">;
}

function fieldOf(arrangement: Arrangement) {
  if (arrangement.kind === "uniform") return uniform;
  return coilField(
    { at: arrangement.origin, angle: arrangement.angle },
    { unit: "A", value: arrangement.current },
  );
}

export function magneticStudy() {
  const world = createTimedWorld(stage, probeStep);
  const layout = result(
    world.install<Arrangement>(
      {
        id: Symbol("Apparatus"),
        initial: {
          kind: "coil",
          current: 2,
          origin: probePoint(0, 0),
          angle: 0,
          fixed: probePoint(0.5, 0),
          traveller: probePoint(1, 0.5),
        },
      },
      (value) => Object.freeze({ ...value }),
    ),
  );

  function publication() {
    const accepted = world.read(layout);
    const arrangement = result(accepted);
    const { kind, current, origin, angle, fixed, traveller } = arrangement;
    const field = fieldOf(arrangement);
    function meter(at: Point<"world">) {
      return Object.freeze({
        at,
        sample: measureFlux({ field, at, when: accepted.tick }),
      });
    }
    return {
      field,
      when: accepted.tick,
      reading: Object.freeze({
        tick: accepted.tick.value,
        revision: accepted.revision,
        kind,
        current,
        source:
          kind === "coil" ? Object.freeze({ at: origin, angle }) : undefined,
        fixed: meter(fixed),
        traveller: meter(traveller),
      }),
    };
  }

  let published = publication();
  function change(edit: (previous: Arrangement) => Arrangement) {
    const previous = world.read(layout);
    if (!previous.accepted) return previous;
    const updated = world.set(layout, edit(previous.result));
    if (updated.accepted) published = publication();
    return updated;
  }

  return {
    read: () => published.reading,
    moveCoil: () =>
      change((prior) => ({
        ...prior,
        origin: probePoint(prior.origin.x + 0.5, prior.origin.y),
        traveller: probePoint(prior.traveller.x + 0.5, prior.traveller.y),
      })),
    turn: () =>
      change((prior) => {
        const { x, y } = prior.origin;
        const turn = (at: Point<"world">) =>
          probePoint(x - (at.y - y), y + (at.x - x));
        return {
          ...prior,
          angle: (prior.angle + Math.PI / 2) % (2 * Math.PI),
          fixed: turn(prior.fixed),
          traveller: turn(prior.traveller),
        };
      }),
    power: (on: boolean) =>
      change((prior) => ({ ...prior, current: on ? 2 : 0 })),
    useUniform: (on: boolean) =>
      change((prior) => ({ ...prior, kind: on ? "uniform" : "coil" })),
    repack: () => comparePackedProbes(published.field, published.when),
    dispose: () => world.dispose(),
  };
}

export function comparePackedProbes(field: MagneticField, when: Tick) {
  const world = createTimedWorld(stage, probeStep);
  const scope = Symbol("Probe lives");
  const count = 200;
  const numbers = Array.from({ length: count }, (_, index) => index);
  const work = {
    selectedRows: 0,
    bulkRowVisits: 0,
    fieldCalls: 0,
    rowForks: 0,
  };
  const counted: MagneticField = {
    sample(at, tick) {
      work.fieldCalls++;
      return field.sample(at, tick);
    },
  };
  function instrument(rows = new PackedGrains()): GrainRows {
    return {
      copy() {
        work.rowForks++;
        return instrument(rows.copy());
      },
      visit(take) {
        return rows.visit((name, x, y) => {
          work.bulkRowVisits++;
          take(name, x, y);
        });
      },
      get(name, into) {
        work.selectedRows++;
        return rows.get(name, into);
      },
      put: rows.put.bind(rows),
      remove: rows.remove.bind(rows),
    };
  }

  try {
    const cloud = result(world.admit(grains(scope, instrument())));
    const frame = () => result(world.read(cloud));
    const acceptedField = result(
      world.install<MagneticField>(
        { id: Symbol("Selected field"), initial: counted },
        (value) => value,
      ),
    );
    const acceptedTick = result(
      world.install(
        { id: Symbol("Requested tick"), initial: when },
        captureTick,
      ),
    );
    const position = (n: number) => probePoint(n / 100, ((n % 7) - 3) / 16);
    result(
      world.set(cloud, {
        kind: "emit",
        grains: [
          ...numbers.map((n) => ({
            number: n + count,
            at: probePoint(-10, n),
          })),
          ...numbers.map((n) => ({ number: n, at: position(n) })),
        ],
      }),
    );
    const probes = numbers.map((n) => {
      const id = frame().member(n);
      if (!id) throw Error("expected an admitted probe");
      const route = result(
        world.bind(
          measureFlux,
          ["field", "positions", "when"],
          { field: acceptedField, positions: cloud, when: acceptedTick },
          (field, positions, when) => ({ field, at: positions.get(id), when }),
        ),
      );
      return { n, id, route };
    });
    function sampleBoth() {
      const start = { ...work };
      const revision = world.revision;
      for (const { id, n, route } of probes) {
        const direct = measureFlux({ field: counted, at: position(n), when });
        const bound = world.evaluate(route);
        const reading = result(bound);
        if (
          frame().member(n) !== id ||
          bound.revision !== revision ||
          direct?.x !== reading?.x ||
          direct?.y !== reading?.y
        )
          throw Error("direct and bound probes disagree");
      }
      return {
        selectedRows: work.selectedRows - start.selectedRows,
        bulkRowVisits: work.bulkRowVisits - start.bulkRowVisits,
        fieldCalls: work.fieldCalls - start.fieldCalls,
        rowForks: work.rowForks - start.rowForks,
      };
    }
    function slots() {
      const positions = new Map<symbol, number>();
      frame().visit((id) => positions.set(id, positions.size));
      return positions;
    }

    const before = sampleBoth();
    const earlier = slots();
    const repackStart = { ...work };
    for (const n of numbers) {
      const id = frame().member(n + count);
      if (!id) throw Error("expected a placeholder");
      result(world.set(cloud, { kind: "retire", id }));
    }
    const repackForks = work.rowForks - repackStart.rowForks;
    const repackVisits = work.bulkRowVisits - repackStart.bulkRowVisits;
    const later = slots();
    const moved = probes.filter(
      ({ id }) => earlier.get(id) !== later.get(id),
    ).length;
    if (moved !== count || earlier.size !== 2 * count || later.size !== count)
      throw Error("the probe comparison needs 200 actual row moves");
    const after = sampleBoth();

    const first = probes[0]!;
    const retained = result(world.evaluate(first.route));
    result(world.set(cloud, { kind: "retire", id: first.id }));
    result(
      world.set(cloud, {
        kind: "emit",
        grains: [{ number: first.n, at: probePoint(9, 9) }],
      }),
    );
    if (
      frame().member(first.n) === first.id ||
      result(world.evaluate(first.route))
    )
      throw Error("a new probe inherited the withdrawn lifetime");

    const idleStart = { ...work };
    const quiet = world.time.advance(360_000);
    result(quiet);
    if (
      quiet.transfers.length ||
      world.time.wake ||
      work.fieldCalls !== idleStart.fieldCalls
    )
      throw Error("passive probes requested periodic work");
    return {
      count,
      moved,
      before,
      after,
      repackForks,
      repackVisits,
      inspectedRows: earlier.size + later.size,
      members: result(world.inspect()).members.length,
      quietTicks: world.time.tick.value,
      quietFieldCalls: work.fieldCalls - idleStart.fieldCalls,
      retained,
    };
  } finally {
    result(world.dispose());
  }
}
