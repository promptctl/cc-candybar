import type { MotionError } from "../../packages/motion/src/contract";
import { Dynamics } from "../../packages/motion/src/dynamics";
import {
  rectangle,
  type Bounds,
  type MaterialFit,
} from "../../packages/motion/src/geometry";
import { groups } from "../../packages/motion/src/groups";
import { atTestEnd } from "./test-end";
import { resolve, type Rule } from "../../packages/motion/src/rules";

// Solver tests supply constants directly. Live settings need a world to
// choose the accepted sample shared by all its rules. Each array stands for
// one installation, so passing the same array again names the same owner.
// Ownership itself is proven through real groups, not through this helper.
export function fixedSettings<K>(groups: Iterable<ReadonlyArray<Rule<K>>>) {
  return resolve(
    Array.from(groups, (rules) => [rules, rules] as const),
    (input, path) => {
      if (typeof input !== "number")
        throw new Error(`Expected a constant at ${path}`);
      return input;
    },
  );
}

export function box(x: number, y: number, w: number, h = 18): Bounds {
  return { originPx: [x, y], sizePx: [w, h], triangles: rectangle(0, 0, w, h) };
}

export function partIds<K, S extends Bounds>(
  world: Dynamics<K, S>,
  key: K,
  now = 0,
): readonly number[] {
  const material = world
    .sample(now, "explicit")
    .materials.find((m) => m.key === key && m.id === undefined);
  return material ? material.fragments.map((f) => f.partId) : [];
}

export function fit<K extends string>(
  layout: Partial<Record<K, Bounds>>,
): MaterialFit<K, Bounds> {
  return {
    kind: "refit",
    members: new Map(
      Object.entries(layout).map(
        ([key, sheet]) =>
          [key as K, { status: "fitted", sheet: sheet as Bounds }] as const,
      ),
    ),
  };
}

// [LAW:behavior-not-structure] Rules reach the solver through the world's
// own groups, so each installation and selector owns what it chose.
export function rig<K extends string>() {
  let now = 0;
  const solver = new Dynamics<K>();
  atTestEnd("the motion solver", () => solver.dispose());
  const faults: MotionError[] = [];
  const changes: boolean[] = [];
  const rules = groups<K>({
    apply: ({ claims }) => solver.configure(now, claims),
    published: (changed) => void changes.push(changed),
    fault: (_, error) => void faults.push(error),
    deliver: () => () => {},
  });
  atTestEnd("the live inputs", rules.dispose);
  return {
    solver,
    rules,
    faults,
    changes,
    at(ms: number) {
      now = ms;
    },
    fit(layout: Partial<Record<K, Bounds>>) {
      solver.fit(now, fit(layout));
    },
    sample(ms: number, mode: "display" | "explicit" = "explicit") {
      now = ms;
      return solver.sample(ms, mode).observation;
    },
    settle(until: number) {
      for (let t = now + 100; t <= until; t += 100) solver.sample((now = t));
    },
  };
}
