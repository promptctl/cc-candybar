import {
  accepted,
  current,
  createTimedWorld,
  measurements,
  type LoadFailure,
} from "@promptctl/candymotion";
import {
  actuation,
  type Body,
  type ConnectionId,
  type BodyForce,
} from "@promptctl/candymotion/rapier";
import { confirmPull, testPull, type Attempt } from "./drive-load.js";
import { amber, breaks, outward } from "./jet.js";
import { centre, star } from "./rapier-star.js";
import { R, force, copy, impulse } from "./rapier-load.js";
import { scene } from "./pictures.js";

export const stops = [-4.125, 4.125].map(
  (x): Body => ({
    id: Symbol("stop"),
    x,
    y: 0,
    shape: { kind: "box", halfWidth: 0.125, halfHeight: 1 },
    restitution: 0.06,
    motion: { kind: "fixed" },
  }),
);
export const failures = measurements((v: LoadFailure<ConnectionId>) => v);
type Star<W extends symbol> = ReturnType<typeof star<W>>;

export function jets<W extends symbol>(
  { world, state, port, cyan, amber: right, seam }: Star<W>,
  criterion = breaks,
) {
  return world.edit((d) => {
    d.submit(port, "cyan", force(cyan, centre(cyan), -8), copy);
    const tested = testPull(
      d,
      accepted(state, (frame) =>
        frame.connection(seam.key)?.id === seam.id ? seam.id : undefined,
      ),
      {
        actuator: amber,
        force: force(right, centre(right), 12),
        capture: (f: BodyForce) => copy(f),
      },
      outward,
      criterion,
    );
    const issue = (p: Attempt<ConnectionId, BodyForce>) =>
      actuation(p.id, p.force, p.failure ? seam : undefined);
    const supply = d.contribute(
      port,
      { source: "amber", decide: () => "once" },
      issue,
      [0],
      [tested.attempt],
      (p) => p!,
      copy,
    );
    const confirmed = confirmPull(
      d,
      tested.attempt,
      issue,
      current(state, (f) => f.applied, Object.is),
      failures,
      (_, edit) => {
        edit.submit(port, "burst", impulse(cyan, centre(cyan), -2), copy);
        edit.submit(port, "burst", impulse(right, centre(right), 2), copy);
      },
    );
    return [confirmed, tested.trial, tested.load, supply] as const;
  });
}

export function comets(start: number) {
  const world = createTimedWorld(Symbol(), {
    unit: "simulation ms",
    value: 10,
  });
  const pair = star(world, R, stops);
  const { state, cyan, amber, seam } = pair;
  const control = scene(world, start, state, (frame, stamp) => ({
    ...stamp,
    left: frame.get(cyan)!,
    right: frame.get(amber)!,
    joined: frame.connection(seam.key)?.id === seam.id,
  }));
  return { ...control, fire: control.input(() => jets(pair)) };
}
