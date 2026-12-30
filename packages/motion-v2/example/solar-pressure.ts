import {
  accepted,
  captureTick,
  current,
  whole,
  type Assembly,
  type Flow,
  type Operation,
  type Receiver,
  type Supply,
  type Tick,
} from "@promptctl/candymotion";
import { copyLoad, horizontal, type Load } from "./solar-mechanics.js";
import { point, quantity, type Surface } from "./solar-types.js";
import { illuminate, lightSpeed, type Beam } from "./sunshine.js";

export const absorb: Operation<ReturnType<typeof illuminate>, Load> = ({
  at,
  projectedArea,
  intensity,
}) => horizontal(at, (intensity.value * projectedArea.value) / lightSpeed);

function sameSurface(a: Surface, b: Surface) {
  return (
    a.at.x === b.at.x &&
    a.at.y === b.at.y &&
    a.projectedArea.value === b.projectedArea.value
  );
}
// Equal forces from two requested exposures are two deliveries.
type Exposure = Load & { readonly sampledAt: number | undefined };
export function sameExposure(a: Exposure, b: Exposure) {
  return (
    a.at.x === b.at.x &&
    a.at.y === b.at.y &&
    a.sampledAt === b.sampledAt &&
    a.x.value === b.x.value &&
    a.y.value === b.y.value
  );
}

// A single exposure at the supplied simulation instant.
export function exposure<W extends symbol>(
  d: Pick<Assembly<W, true>, "install" | "derive">,
  selected: Surface,
  beam: Beam,
  at: Tick,
) {
  const surface = d.install(
    { id: Symbol("surface"), initial: selected },
    {
      exact: (s) => ({
        at: point(s.at),
        projectedArea: quantity(s.projectedArea),
      }),
    },
  );
  const tick = d.install(
    { id: Symbol("sample tick"), initial: at },
    { exact: captureTick },
  );
  const load = d.install<Exposure>(
    {
      id: Symbol("force"),
      initial: { ...horizontal(selected.at, 0), sampledAt: undefined },
    },
    {
      exact: (sample) => ({ ...copyLoad(sample), sampledAt: sample.sampledAt }),
    },
  );
  const law = d.derive(
    whole(load, sameExposure),
    (incident: ReturnType<typeof illuminate> & { sampledAt: number }) => ({
      ...absorb(incident),
      sampledAt: incident.sampledAt,
    }),
    ["surface", "tick"],
    {
      surface: accepted(surface, (s) => s, sameSurface),
      tick: accepted(
        tick,
        (t) => t,
        (a, b) => a.unit === b.unit && a.value === b.value,
      ),
    },
    (s, instant) => ({
      ...illuminate(s, beam, instant),
      sampledAt: instant.value,
    }),
  );
  return {
    surface,
    tick,
    load,
    law,
    force: current(load, (f) => f, sameExposure),
  };
}

export const light: Supply<Load> = {
  source: "radiation",
  decide: (force) => (force.x.value === 0 ? "wait" : "once"),
};

export const deliver: Operation<Load, Load> = (load) => load;

export function reacting(
  receiver: Receiver<Load, number>,
): Receiver<Flow<Load>, number> {
  function directed({ amount, direction }: Flow<Load>) {
    if (direction === "credit") return amount;
    return {
      at: amount.at,
      x: { unit: "N", value: -amount.x.value },
      y: { unit: "N", value: -amount.y.value },
    } as const;
  }
  return {
    receive: ([first, ...rest]) =>
      receiver.receive([directed(first), ...rest.map(directed)]),
  };
}
