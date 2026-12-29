import { worldPoint } from "@promptctl/candymotion";
import type { Pose } from "@promptctl/candymotion/rapier";
import { playback } from "./host.js";
import { pictures } from "./pictures.js";
import type { corners } from "./rapier-mount.js";
import { result } from "./result.js";

export interface PairPicture {
  readonly tick: number;
  readonly revision: number;
  readonly a: Pose;
  readonly b: Pose;
  readonly joint: { readonly x: number; readonly y: number };
}

// The fixed connection requires both live ends. Take their poses and
// the corner from a single accepted sample, even when attaching late.
export function pair(
  {
    world,
    state,
    key,
    hit,
  }: Pick<ReturnType<typeof corners>, "world" | "state" | "key" | "hit">,
  start: number,
) {
  const control = playback(world.time, start);
  const frames = pictures(
    world,
    state,
    ({ tick, revision, result: frame }): PairPicture => {
      const link = frame.connection(key)!;
      const a = frame.get(link.a.frame.local)!,
        b = frame.get(link.b.frame.local)!;
      return { tick: tick.value, revision, a, b, joint: worldPoint(a, link.a) };
    },
  );
  return {
    ...control,
    ...frames,
    strike: control.input(() => {
      result(hit());
    }),
    dispose() {
      result(world.dispose());
    },
  };
}
export { corners, sign } from "./rapier-mount.js";
