import type { Dynamics } from "./dynamics.js";
import type { edit } from "./edit.js";
import type { Bounds } from "./geometry.js";
import { replaceRules, type ReadSample, type Roster } from "./groups.js";

// [LAW:single-enforcer] [LAW:one-way-deps] Live edits, forks, and headless
// unit solvers resolve ownership and perform the same ordered operations
// without pulling DOM layout declarations into the pure physics layer.
export function applyEdit<K extends string, S extends Bounds>(
  physical: Dynamics<K, S>,
  base: Roster<K>,
  now: number,
  commands: ReturnType<typeof edit<K>>,
  read: ReadSample,
) {
  const { changes, actions } = commands;
  const next = replaceRules(base, changes, read);
  if (next !== base) physical.configure(now, next.claims);
  for (const action of actions) {
    switch (action.kind) {
      case "afterAssembly":
        physical.afterAssembly(now, action.press);
        break;
      case "supply":
        physical.transfer(now, action.key, action.flow, action.admission);
        break;
      case "heat":
        physical.heat(now, action.key, action.edit);
        break;
      case "deposit":
        physical.deposit(
          now,
          action.population,
          action.samples,
          action.options,
        );
        break;
      case "strike":
        physical.kick(now, action.key, action.point, action.impulse);
        break;
    }
  }
  return next;
}
