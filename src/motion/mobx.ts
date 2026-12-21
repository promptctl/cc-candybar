import { reaction } from "mobx";
import type { Source } from "./inputs.js";

// [LAW:effects-at-boundaries] Only selectors are reactive. Events stay
// synchronous so two identical impulses in one transaction remain distinct.
export function fromMobx<T>(read: () => T): Source<T> {
  return {
    get: read,
    subscribe(changed) {
      return reaction(read, () => changed(), {
        onError: (error) => {
          throw error;
        },
      });
    },
  };
}
