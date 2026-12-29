import {
  accepted,
  type createTimedWorld,
  type Reading,
  type Sample,
  type Tick,
} from "@promptctl/candymotion";
import { result } from "./result.js";

export interface Stamp {
  readonly tick: number;
  readonly revision: number;
}

// Both paths project the stamp and value from one accepted observation.
export function pictures<W extends symbol, T extends object, P extends object>(
  world: Pick<ReturnType<typeof createTimedWorld<W>>, "read" | "watch">,
  state: Reading<W, T>,
  project: (frame: T) => P,
) {
  function picture({
    result,
    tick,
    revision,
  }: Sample<T> & { tick: Tick }): P & Stamp {
    return { ...project(result), tick: tick.value, revision };
  }
  return {
    read() {
      const sample = world.read(state);
      if (!sample.accepted) throw Error(sample.cause);
      return picture(sample);
    },
    observe(draw: (frame: P & Stamp) => void) {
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
