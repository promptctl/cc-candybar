import { resolve, type Rule } from "../../packages/motion/src/rules";

// Solver tests supply constants directly. Live settings need a world to
// choose the accepted sample shared by all its rules.
export function fixedSettings<K>(groups: Iterable<readonly Rule<K>[]>) {
  return resolve(groups, (input, path) => {
    if (typeof input !== "number") throw new Error(`Expected a constant at ${path}`);
    return input;
  });
}
