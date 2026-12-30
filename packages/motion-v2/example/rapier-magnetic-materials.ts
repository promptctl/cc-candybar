import {
  accepted,
  createTimedWorld,
  fixedMoment,
  skipContribution,
  type Quantity,
} from "@promptctl/candymotion";
import {
  assembly,
  captureLoad,
  type AssemblyInput,
  type Body,
  type BodyForce,
  type BodyImpulse,
  type BodyId,
} from "@promptctl/candymotion/rapier";
import { counted, nativeCost } from "./rapier-counters.js";
import { result } from "./result.js";

const stage = Symbol("Magnetic materials");
const step = { unit: "simulation ms", value: 100 } as const;
export const fixedSource = "Fixed moment";
export const impulseSource = "Start impulse";

const gradientAt = (value: number): Quantity<"T/m"> => ({ unit: "T/m", value });
const moment = fixedMoment({ unit: "A·m²", value: 5 });
function captureGradient({ unit, value }: Quantity<"T/m">): Quantity<"T/m"> {
  if (unit !== "T/m" || !Number.isFinite(value))
    throw RangeError("expected a finite magnetic derivative in T/m");
  return Object.freeze({ unit, value });
}

function centre(id: BodyId) {
  return { frame: { local: id }, x: 0, y: 0 };
}

function force(id: BodyId, value: number): BodyForce {
  return {
    target: { id, accepts: "N" },
    at: centre(id),
    x: { unit: "N", value },
    y: { unit: "N", value: 0 },
  };
}

function impulse(id: BodyId, value: number): BodyImpulse {
  return {
    target: { id, accepts: "N s" },
    at: centre(id),
    x: { unit: "N s", value },
    y: { unit: "N s", value: 0 },
  };
}

export function fixedMaterialStudy(fork: Parameters<typeof counted>[0]) {
  const world = createTimedWorld(stage, step);
  const cost = nativeCost();
  const body: Body = {
    id: Symbol("Fixed magnet"),
    x: 0.5,
    y: 0,
    shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
    motion: { kind: "dynamic", density: 1 },
  };
  const [state, port, gradient, bias] = result(
    world.edit((draft) => {
      const [state, port] = assembly(
        draft,
        { ...fork, ...counted(fork, () => cost) },
        { gravity: { x: 0, y: 0 }, bodies: [body] },
      );
      return [
        state,
        port,
        draft.install(
          { id: Symbol("Held magnetic derivative"), initial: gradientAt(0.4) },
          captureGradient,
        ),
        draft.install({ id: Symbol("Separate flux bias"), initial: 0 }),
      ] as const;
    }),
  );
  const initial = result(world.read(state));
  const id = initial.member(body.id)!;
  const meter = result(
    world.bind(
      moment,
      ["derivative"],
      { derivative: gradient },
      (value) => value,
    ),
  );
  let pose = initial.get(id)!;
  const observed = result(
    world.watch(
      [accepted(state, (frame) => frame.get(id), Object.is)],
      (value) => value,
      ({ result: value }) => {
        if (value) pose = value;
      },
    ),
  );
  let selections = 0;
  let evaluations = 0;
  const [installed] = result(
    world.edit(
      (draft) =>
        [
          draft.contribute(
            port,
            { source: fixedSource, decide: () => "repeat" },
            (amount: number) => force(id, amount),
            ["derivative"],
            {
              derivative: accepted(gradient, (reading) => {
                selections++;
                return reading.value;
              }),
            },
            (value) => {
              evaluations++;
              return moment(gradientAt(value)).value || skipContribution;
            },
            captureLoad,
          ),
        ] as const,
    ),
  );

  let motor: typeof installed | undefined = installed;
  let derivative = result(world.read(gradient)).value;
  let measured = result(world.evaluate(meter)).value;
  let receipts: readonly {
    source: string;
    value: number;
    unit: "N" | "N s";
  }[] = [];

  function advance(ticks = 1) {
    const applied = world.time.advance(ticks);
    if (applied.completed)
      receipts = applied.transfers.flatMap((transfer) => {
        if (transfer.kind !== "contribution" || transfer.to !== port) return [];
        const amount = transfer.amount as AssemblyInput;
        if (!("target" in amount) || amount.target.id !== id) return [];
        return [
          {
            source: transfer.source,
            value: amount.x.value,
            unit: amount.x.unit,
          },
        ];
      });
    return applied;
  }

  return {
    body: id,
    get wake() {
      return world.time.wake;
    },
    read() {
      return {
        tick: world.time.tick.value,
        revision: world.revision,
        steps: cost.steps,
        selections,
        evaluations,
        gradient: derivative,
        force: measured,
        x: pose.x,
        vx: pose.vx,
        spin: pose.spin,
        receipts,
      };
    },
    setGradient(value: number) {
      const edited = world.set(gradient, gradientAt(value));
      if (edited.accepted) {
        derivative = result(world.read(gradient)).value;
        measured = result(world.evaluate(meter)).value;
      }
      return edited;
    },
    setBias: (value: number) => world.set(bias, value),
    advance,
    impulseOnce() {
      const submitted = world.edit((draft) => {
        if (motor) draft.withdraw(motor);
        if (measured !== 0)
          draft.submit(
            port,
            impulseSource,
            impulse(id, measured * (step.value / 1_000)),
            captureLoad,
          );
      });
      if (!submitted.accepted) return submitted;
      motor = undefined;
      return advance();
    },
    dispose() {
      observed.unsubscribe();
      return world.dispose();
    },
  };
}
