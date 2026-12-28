import {
  accepted,
  type AppliedLoad,
  type Assembly,
  type Evolution,
  type LoadReceiver,
  type Local,
  type Receiving,
  type Step,
  type Point,
  type Quantity,
  type Receiver,
  type Supply,
} from "@promptctl/candymotion";

import { point, quantity } from "./solar-types.js";

// The receiving port supplies the target. These 1 kg bodies are guided along world x.
export type Load = Pick<
  AppliedLoad<LoadReceiver<symbol, "N">>,
  "at" | "x" | "y"
>;
export function horizontal(at: Point<"world">, newtons: number): Load {
  return { at, x: { unit: "N", value: newtons }, y: { unit: "N", value: 0 } };
}
export function copyLoad({ at, x, y }: Load): Load {
  return { at: point(at), x: quantity(x), y: quantity(y) };
}

export interface Wind {
  readonly sample: (at: Point<"world">) => Quantity<"m/s">;
}
// The 1 kg guide uses the same step to predict drag alone and to
// integrate the received total. Only the latter advances history.
function integrate(speed: number, force: number, step: Step) {
  const impulse = (force * step.value) / 1000;
  return { next: speed + impulse, impulse };
}

type Drag = Load & { readonly resample: boolean };
export type WindPort<W extends symbol> = Local<Receiving<W, Drag>>;
export const airflow: Supply<Drag> = {
  source: "wind",
  decide: (force) => (force.resample ? "repeat" : "once"),
};

export function copyDrag(load: Drag): Drag {
  return { ...copyLoad(load), resample: load.resample };
}

export function drag({
  at,
  air,
  speed,
  step,
}: {
  at: Point<"world">;
  air: Quantity<"m/s">;
  speed: Quantity<"m/s">;
  step: Step;
}): Drag {
  const force = air.value - speed.value; // linear coefficient 1 kg/s
  // A one-off pulse can cancel drag. Keep sampling while drag alone
  // can change this speed, even when the combined forces balance.
  const resample = integrate(speed.value, force, step).next !== speed.value;
  return { ...horizontal(at, force), resample };
}

export function guidedBody(initial: number) {
  const receiver: Receiver<Load, number> = {
    continuation: { exact: copyLoad },
    receive(loads) {
      return loads.reduce((sum, load) => sum + load.x.value, 0);
    },
  };
  const motion: Evolution<
    number,
    number | undefined,
    readonly [number, number]
  > = {
    initial,
    continuation: "exact",
    evolve(prior, force, interval) {
      const { next, impulse } = integrate(prior, force ?? 0, interval.step);
      return { next, output: [next, impulse], needs: [] };
    },
  };
  return { receiver, motion };
}

// Only the measurement fixture keeps past batches. The body needs no log.
export function mechanics(initial: number) {
  const { receiver, motion } = guidedBody(initial);
  const batches: Array<readonly Load[]> = [];
  const measured: Receiver<Load, number> = {
    ...receiver,
    receive(loads) {
      batches.push(loads);
      return receiver.receive(loads);
    },
  };
  return { receiver: measured, motion, batches };
}

export function mount<W extends symbol>(
  edit: Pick<Assembly<W, true>, "install" | "receive">,
  body: ReturnType<typeof guidedBody>,
) {
  const speed = edit.install({
    id: Symbol("m/s"),
    initial: body.motion.initial,
  });
  const impulse = edit.install({ id: Symbol("N s"), initial: 0 });
  const port = edit.receive([speed, impulse], body.receiver, body.motion);
  return { port, speed, impulse };
}

export function inWind<W extends symbol>(
  edit: Pick<Assembly<W, true>, "install" | "receive" | "contribute">,
  at: Point<"world">,
  field: Wind,
  body: ReturnType<typeof guidedBody>,
) {
  const { port, speed, impulse } = mount(edit, body);
  const target: WindPort<W> = port;
  const wind = edit.contribute(
    target,
    airflow,
    drag,
    ["speed"],
    { speed: accepted(speed) },
    (v, interval) => ({
      step: interval.step,
      at,
      air: field.sample(at),
      speed: { unit: "m/s", value: v },
    }),
    copyDrag,
  );
  return { port, speed, impulse, wind };
}
