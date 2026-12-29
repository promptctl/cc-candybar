import {
  worldPoint,
  type createTimedWorld,
  type Outcome,
  type Reading,
} from "@promptctl/candymotion";
import type {
  BodyId,
  AssemblyFrame,
  Connection,
} from "@promptctl/candymotion/rapier";
import { scene, type Stamp } from "./pictures.js";

// The scene keeps both plates when the mount opens. The rivet belongs
// to this particular connection, even if its key is later used again.
type Poses = Pick<AssemblyFrame, "get" | "connection">;
function plates(
  tide: BodyId,
  sun: BodyId,
  mount: Pick<Connection, "key" | "id">,
) {
  return (frame: Poses, stamp: Stamp) => {
    const a = frame.get(tide)!,
      b = frame.get(sun)!;
    const link = frame.connection(mount.key);
    const joint =
      link?.id === mount.id
        ? worldPoint(a, link.a.frame.local === tide ? link.a : link.b)
        : undefined;
    return { ...stamp, a, b, joint };
  };
}

export type PairPicture = ReturnType<ReturnType<typeof plates>>;

export function pair<W extends symbol>(
  {
    world,
    state,
    link,
    a,
    b,
    release,
    hit,
  }: {
    world: Pick<
      ReturnType<typeof createTimedWorld<W>>,
      "time" | "read" | "watch" | "dispose"
    >;
    state: Reading<W, Poses>;
    link: Pick<Connection, "key" | "id">;
    a: BodyId;
    release: () => Outcome<unknown>;
    b: BodyId;
    hit: () => Outcome<unknown>;
  },
  start: number,
) {
  const control = scene(world, start, state, plates(a, b, link));
  return {
    ...control,
    release: control.input(release),
    strike: control.input(hit),
  };
}
export { corners, sign } from "./rapier-mount.js";
