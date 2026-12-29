import {
  worldPoint,
  type createTimedWorld,
  type Outcome,
  type Point,
  type Reading,
} from "@promptctl/candymotion";
import type { BodyId, Frame } from "@promptctl/candymotion/rapier";
import { playback } from "./host.js";
import { pictures, type Stamp } from "./pictures.js";
import { result } from "./result.js";

// Tide carries the mark and Sun receives the strike, whichever way
// the joint was declared. Both bodies are required by this mount.
type Mark = Point<{ readonly local: BodyId }>;
type Poses = Pick<Frame, "get">;
function plates(mark: Mark, sun: BodyId) {
  return (frame: Poses, stamp: Stamp) => {
    const a = frame.get(mark.frame.local)!,
      b = frame.get(sun)!;
    return { ...stamp, a, b, joint: worldPoint(a, mark) };
  };
}

export type PairPicture = ReturnType<ReturnType<typeof plates>>;

export function pair<W extends symbol>(
  {
    world,
    state,
    mark,
    b,
    hit,
  }: {
    world: Pick<
      ReturnType<typeof createTimedWorld<W>>,
      "time" | "read" | "watch" | "dispose"
    >;
    state: Reading<W, Poses>;
    mark: Mark;
    b: BodyId;
    hit: () => Outcome<unknown>;
  },
  start: number,
) {
  const control = playback(world.time, start);
  return {
    ...control,
    ...pictures(world, state, plates(mark, b)),
    strike: control.input(() => {
      result(hit());
    }),
    dispose() {
      result(world.dispose());
    },
  };
}
export { corners, sign } from "./rapier-mount.js";
