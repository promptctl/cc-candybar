import { resolve, type Rule } from "../../packages/motion/src/rules";

// Solver tests supply constants directly. Live settings need a world to
// choose the accepted sample shared by all its rules. Each array stands for
// one installation, so passing the same array again names the same owner.
// Ownership itself is proven through real groups, not through this helper.
export function fixedSettings<K>(groups: Iterable<readonly Rule<K>[]>) {
  return resolve(
    Array.from(groups, (rules) => [rules, rules] as const),
    (input, path) => {
      if (typeof input !== "number") throw new Error(`Expected a constant at ${path}`);
      return input;
    },
  );
}
