import {
  accepted,
  type createTimedWorld,
  type Reading,
  type Sample,
  type Tick,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { playback } from "./host.js";

export interface Stamp {
  readonly tick: number;
  readonly revision: number;
}

// Both paths project the stamp and value from one accepted observation.
export function pictures<W extends symbol, T extends object, P>(
  world: Pick<ReturnType<typeof createTimedWorld<W>>, "read" | "watch">,
  state: Reading<W, T>,
  project: (frame: T, stamp: Stamp) => P,
) {
  function picture({ result, tick, revision }: Sample<T> & { tick: Tick }): P {
    return project(result, { tick: tick.value, revision });
  }
  return {
    read() {
      const sample = world.read(state);
      if (!sample.accepted) throw Error(sample.cause);
      return picture(sample);
    },
    observe(draw: (frame: P) => void) {
      return result(
        world.watch(
          [accepted(state, (f) => f, Object.is)],
          (f) => f,
          (sample) => draw(picture(sample)),
        ),
      );
    },
  };
}

export type SceneWorld<W extends symbol> = Pick<
  ReturnType<typeof createTimedWorld<W>>,
  "read" | "watch" | "time" | "dispose"
>;

// A scene owns one world's playback. Any number of views can borrow
// its pictures, and closing a view never disposes the scene.
export function scene<W extends symbol, T extends object, P>(
  world: SceneWorld<W>,
  start: number,
  state: Reading<W, T>,
  project: (frame: T, stamp: Stamp) => P,
) {
  return {
    ...playback(world.time, start),
    ...pictures(world, state, project),
    dispose() {
      result(world.dispose());
    },
  };
}
