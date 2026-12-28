import {
  accepted,
  type AppliedLoad,
  type Assembly,
  type Evolution,
  type LoadReceiver,
  type Point,
  type Quantity,
  type Receiver,
  type Tick,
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
  readonly sample: (at: Point<"world">, time: Tick) => Quantity<"m/s">;
}
export function drag({
  at,
  air,
  speed,
}: {
  at: Point<"world">;
  air: Quantity<"m/s">;
  speed: Quantity<"m/s">;
}) {
  return horizontal(at, air.value - speed.value); // linear coefficient 1 kg/s
}

export function mechanics(initial: number) {
  const batches: Array<readonly Load[]> = [];
  const receiver: Receiver<Load, number> = {
    continuation: { exact: copyLoad },
    receive(loads) {
      batches.push(loads);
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
      const impulse = ((force ?? 0) * interval.step.value) / 1000;
      const next = prior + impulse;
      return { next, output: [next, impulse], needs: [] };
    },
  };
  return { receiver, motion, batches };
}

export function inWind<W extends symbol>(
  edit: Assembly<W, true>,
  at: Point<"world">,
  field: Wind,
  body: ReturnType<typeof mechanics>,
) {
  const speed = edit.install({
    id: Symbol("m/s"),
    initial: body.motion.initial,
  });
  const impulse = edit.install({ id: Symbol("N s"), initial: 0 });
  const port = edit.receive([speed, impulse], body.receiver, body.motion);
  const wind = edit.contribute(
    port,
    { source: "wind", decide: () => "once" },
    drag,
    ["speed"],
    { speed: accepted(speed) },
    (v, interval) => ({
      at,
      air: field.sample(at, interval.start),
      speed: { unit: "m/s", value: v },
    }),
    copyLoad,
  );
  return { port, speed, impulse, wind };
}
