import {
  captureTick,
  createTimedWorld,
  grains,
  PackedGrains,
  type GrainRows,
  type Tick,
} from "@promptctl/candymotion";
import {
  measureFlux,
  probePoint,
  type MagneticField,
} from "./magnetic-reading.js";
import { result } from "./result.js";

const stage = Symbol("Packed magnetic probes");
export const probeStep = { unit: "simulation ms", value: 10 } as const;

export function comparePackedProbes(
  field: MagneticField,
  when: Tick,
  layout: GrainRows = new PackedGrains(),
) {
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
  function instrument(rows: GrainRows): GrainRows {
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
    const cloud = result(world.admit(grains(scope, instrument(layout))));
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
      const roster = frame();
      for (const { id, n, route } of probes) {
        const direct = measureFlux({ field: counted, at: position(n), when });
        const bound = world.evaluate(route);
        const reading = result(bound);
        if (
          roster.member(n) !== id ||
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
