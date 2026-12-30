import {
  accepted,
  createTimedWorld,
  fixedMoment,
  type Local,
  type Quantity,
  type Reference,
  type Tick,
  type TimedEdit,
} from "@promptctl/candymotion";
import {
  assembly,
  type AssemblyFrame,
  type Body,
} from "@promptctl/candymotion/rapier";
import { appointCoil, type CoilCurrent } from "./coil-schedule.js";
import { step } from "./drive.js";
import { coilField } from "./magnetic-field.js";
import {
  observeFlux,
  probePoint,
  type MagneticField,
} from "./magnetic-reading.js";
import { counted, nativeCost } from "./rapier-counters.js";
import {
  captureGradient,
  contributeFixed,
  fixedSource,
  gradientAt,
} from "./rapier-magnetic-materials.js";
import { result } from "./result.js";

const stage = Symbol("Coil schedule");
type Stage = typeof stage;
type Fork = Parameters<typeof counted>[0];
const derivative = (amps: CoilCurrent) => 0.2 * amps;
const magnet = fixedMoment({ unit: "A·m²", value: 5 });
const fixedProbe = probePoint(0.5, 0);
const winding = { at: probePoint(0, 0), angle: 0 };

function receiver<T>(
  fork: Fork,
  install: (draft: TimedEdit<Stage>) => Local<Reference<Stage, T>>,
  gradient: (drive: T) => number,
) {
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
      return [state, port, install(draft)] as const;
    }),
  );
  const initial = result(world.read(state));
  const id = initial.member(body.id)!;
  let pose = initial.get(id);
  let selections = 0;
  let evaluations = 0;
  const [motor, member] = result(
    world.edit(
      (draft) =>
        [
          contributeFixed(
            draft,
            port,
            id,
            fixedSource,
            accepted(drive, (value) => {
              selections++;
              return gradient(value);
            }),
            (value) => {
              evaluations++;
              return gradientAt(value);
            },
            magnet,
          ),
          draft.connect(
            [
              {
                role: "magnet",
                accepts: (frame: AssemblyFrame) => frame.get(id) !== undefined,
              },
            ] as const,
            { magnet: state },
          ),
        ] as const,
    ),
  );
  const motion = result(
    world.watch(
      [accepted(state, (frame) => frame.get(id), Object.is)],
      (value) => value,
      ({ result: value }) => {
        pose = value;
      },
    ),
  );
  return {
    world,
    state,
    port,
    id,
    drive,
    retire() {
      const removal = world.edit((draft) => {
        draft.withdraw(motor);
        draft.withdraw(member);
        draft.withdraw(port);
        draft.withdraw(state);
      });
      if (removal.accepted) pose = undefined;
      return removal;
    },
    read() {
      return {
        tick: world.time.tick.value,
        pose,
        selections,
        evaluations,
        steps: cost.steps,
        restores: cost.restores,
        snapshots: cost.snapshots,
      };
    },
    dispose() {
      motion.unsubscribe();
      return world.dispose();
    },
  };
}

// A boundary can change the probe reading before a body takes a step.
function probe<T, Value extends number>(
  world: ReturnType<typeof createTimedWorld<Stage>>,
  source: Reference<Stage, T>,
  select: (source: T) => Value,
  fieldAt: (value: Value) => MagneticField,
) {
  let measurements = 0;
  let reading: { value: Value; flux: number; sampledAt: number };
  const meter = result(
    observeFlux(
      world.watch,
      accepted(source, select),
      fixedProbe,
      fieldAt,
      ({ source: value, when, flux }) => {
        if (!flux) throw Error("expected a field reading");
        measurements++;
        reading = { value, flux: flux.x, sampledAt: when.value };
      },
    ),
  );
  return {
    read: () => ({ ...reading, measurements }),
    dispose: () => meter.unsubscribe(),
  };
}

export function coilSchedule(fork: Fork) {
  const station = receiver<CoilCurrent>(
    fork,
    (draft) =>
      draft.install<CoilCurrent>({ id: Symbol("Coil current"), initial: 0 }),
    derivative,
  );
  const { world, state, port, id, drive } = station;
  const meter = probe(
    world,
    drive,
    (amps) => amps,
    (value) => coilField(winding, { unit: "A", value }),
  );
  return {
    world,
    state,
    port,
    id,
    schedule: (start: Tick) =>
      world.edit((draft) => appointCoil(draft, drive, start)),
    read() {
      const { value: current, ...sample } = meter.read();
      const motion = station.read();
      return {
        ...motion,
        pose: motion.pose!,
        ...sample,
        current,
        gradient: derivative(current),
      };
    },
    dispose() {
      meter.dispose();
      return station.dispose();
    },
  };
}

const tesla = (value: number): Quantity<"T"> => ({ unit: "T", value });

export function uniformCoil(fork: Fork) {
  const station = receiver<Quantity<"T/m">>(
    fork,
    (draft) =>
      draft.install(
        { id: Symbol("Field gradient"), initial: gradientAt(0) },
        captureGradient,
      ),
    ({ value }) => value,
  );
  const { world, state, port, id, drive } = station;
  let gradient = 0;
  const derivativeMeter = result(
    world.watch(
      [accepted(drive, ({ value }) => value)],
      (value) => value,
      ({ result: value }) => {
        gradient = value;
      },
    ),
  );
  const bias = result(
    world.install(
      { id: Symbol("Uniform field"), initial: tesla(0.4) },
      ({ unit, value }) => {
        if (unit !== "T" || !Number.isFinite(value))
          throw RangeError("expected finite tesla");
        return Object.freeze(tesla(value));
      },
    ),
  );
  const meter = probe(
    world,
    bias,
    ({ value }) => value,
    (flux) => ({
      sample: () => ({ frame: "world", x: tesla(flux), y: tesla(0) }),
    }),
  );
  return {
    world,
    state,
    port,
    id,
    setGradient: (value: number) => world.set(drive, gradientAt(value)),
    setBias: (value: number) => world.set(bias, tesla(value)),
    retireReceiver: station.retire,
    read() {
      const { value, ...sample } = meter.read();
      return {
        ...station.read(),
        ...sample,
        bias: value,
        gradient,
      };
    },
    dispose() {
      derivativeMeter.unsubscribe();
      meter.dispose();
      return station.dispose();
    },
  };
}
