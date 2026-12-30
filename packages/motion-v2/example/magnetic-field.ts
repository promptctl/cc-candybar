import {
  captureTick,
  createWorld,
  placedVectorField,
  type Point,
  type Quantity,
  type WorldVector,
} from "@promptctl/candymotion";
import {
  measureFlux,
  probePoint,
  type MagneticField,
} from "./magnetic-reading.js";
import { comparePackedProbes } from "./magnetic-probes.js";
import { result } from "./result.js";

const stage = Symbol("Magnetic meters");
const winding = Symbol("Coil metres");
const when = captureTick({ unit: "simulation tick", value: 0 });
type Flux = WorldVector<"T">;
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
  const world = createWorld(stage);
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
        sample: measureFlux({ field, at, when }),
      });
    }
    return {
      field,
      reading: Object.freeze({
        tick: when.value,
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
    repack: () => comparePackedProbes(published.field, when),
    dispose: () => world.dispose(),
  };
}
