import {
  accepted,
  captureTick,
  createTimedWorld,
  fixedMoment,
  type Tick,
} from "@promptctl/candymotion";
import { assembly, type Body } from "@promptctl/candymotion/rapier";
import { step } from "./drive.js";
import { coilField } from "./magnetic-field.js";
import { measureFlux, probePoint } from "./magnetic-reading.js";
import { counted, nativeCost } from "./rapier-counters.js";
import {
  contributeFixed,
  fixedSource,
  gradientAt,
} from "./rapier-magnetic-materials.js";
import { result } from "./result.js";

const stage = Symbol("Coil schedule");
type Current = -2 | 0 | 1 | 2;
const derivative = (amps: Current) => gradientAt(0.2 * amps);
const magnet = fixedMoment({ unit: "A·m²", value: 5 });
const fixedProbe = probePoint(0.5, 0);
const winding = { at: probePoint(0, 0), angle: 0 };

export function coilSchedule(fork: Parameters<typeof counted>[0]) {
  const world = createTimedWorld(stage, step);
  const cost = nativeCost();
  const body: Body = {
    id: Symbol("Fixed magnet"),
    x: 0.5,
    y: 0,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  const [state, port, drive] = result(
    world.edit((draft) => {
      const [state, port] = assembly(
        draft,
        { ...fork, ...counted(fork, () => cost) },
        { gravity: { x: 0, y: 0 }, bodies: [body] },
      );
      return [
        state,
        port,
        draft.install<Current>({ id: Symbol("Coil current"), initial: 0 }),
      ] as const;
    }),
  );
  const initial = result(world.read(state));
  const id = initial.member(body.id)!;
  let pose = initial.get(id)!;
  let selections = 0;
  let evaluations = 0;
  result(
    world.edit((draft) => {
      contributeFixed(
        draft,
        port,
        id,
        fixedSource,
        accepted(drive, (amps) => {
          selections++;
          return amps;
        }),
        (amps) => {
          evaluations++;
          return derivative(amps);
        },
        magnet,
      );
    }),
  );

  // A boundary can change the probe reading before a body takes a step.
  let measurements = 0;
  function measure(current: Current, when: Tick) {
    const field = coilField(winding, { unit: "A", value: current });
    const sample = measureFlux({ field, at: fixedProbe, when });
    if (!sample) throw Error("expected a coil reading");
    measurements++;
    return {
      current,
      flux: sample.x,
      gradient: derivative(current).value,
      sampledAt: when.value,
    };
  }
  let reading: ReturnType<typeof measure>;
  const meter = result(
    world.watch(
      [accepted(drive)],
      (amps) => amps,
      ({ result: amps, tick }) => {
        reading = measure(amps, tick);
      },
    ),
  );
  const motion = result(
    world.watch(
      [accepted(state, (frame) => frame.get(id), Object.is)],
      (value) => value,
      ({ result: value }) => {
        if (value) pose = value;
      },
    ),
  );

  return {
    world,
    state,
    port,
    id,
    schedule(start: Tick) {
      return world.edit((draft) => {
        const { unit, value } = captureTick(start);
        const change = (offset: number, cause: string, amps: Current) =>
          draft.queue(
            { unit, value: value + offset },
            cause,
            drive,
            () => amps,
          );
        return [
          change(0, "Energize", 1),
          change(1, "Full current", 2),
          change(4, "Reverse", -2),
          change(5, "Switch off", 0),
        ] as const;
      });
    },
    read() {
      return {
        ...reading,
        tick: world.time.tick.value,
        pose,
        selections,
        evaluations,
        measurements,
        steps: cost.steps,
        restores: cost.restores,
        snapshots: cost.snapshots,
      };
    },
    dispose() {
      motion.unsubscribe();
      meter.unsubscribe();
      return world.dispose();
    },
  };
}
