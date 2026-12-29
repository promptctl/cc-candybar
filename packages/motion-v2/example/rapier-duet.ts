import { worldPoint, type Outcome, type Reading } from "@promptctl/candymotion";
import type {
  BodyId,
  AssemblyFrame,
  Connection,
} from "@promptctl/candymotion/rapier";
import { scene, type SceneWorld, type Stamp } from "./pictures.js";

// A plate can outlive the rivet. A replacement under either the plate
// name or the mount name has a different lifetime.
type Poses = Pick<AssemblyFrame, "get" | "connection">;
interface Mount {
  readonly a: BodyId;
  readonly b: BodyId;
  readonly link: Pick<Connection, "key" | "id">;
}
function plates({ a: tide, b: sun, link: mount }: Mount) {
  return (frame: Poses, stamp: Stamp) => {
    const a = frame.get(tide),
      b = frame.get(sun);
    const link = frame.connection(mount.key);
    if (!a || !b || link?.id !== mount.id)
      return { ...stamp, a, b, joint: undefined };
    const joint = worldPoint(a, link.a.frame.local === tide ? link.a : link.b);
    return { ...stamp, a, b, joint };
  };
}

export type PairPicture = ReturnType<ReturnType<typeof plates>>;

export function pair<W extends symbol>(
  trial: Mount & {
    world: SceneWorld<W>;
    state: Reading<W, Poses>;
    release: () => Outcome<unknown>;
    hit: () => Outcome<unknown>;
  },
  start: number,
) {
  const { world, state, release, hit } = trial;
  const control = scene(world, start, state, plates(trial));
  return {
    ...control,
    release: control.input(release),
    strike: control.input(hit),
  };
}
export { corners, sign } from "./rapier-mount.js";
