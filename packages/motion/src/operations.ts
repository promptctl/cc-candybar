import type { Dynamics } from "./dynamics.js";
import type { edit } from "./edit.js";
import { replaceRules, type ReadSample, type Roster } from "./groups.js";
import type { Sheet } from "./layout.js";

// [LAW:single-enforcer] Live edits and experiments
// resolve ownership and perform the same ordered physical operations.
export function applyEdit<K extends string>(
  physical: Dynamics<K, Sheet>,
  base: Roster<K>,
  now: number,
  commands: ReturnType<typeof edit<K>>,
  read: ReadSample,
) {
  const { changes, actions } = commands;
  const next = replaceRules(base, changes, read);
  if (next !== base) physical.configure(now, next.claims);
  for (const action of actions) {
    if ("flow" in action)
      physical.transfer(now, action.key, action.flow, action.admission);
    else physical.kick(now, action.key, action.point, action.impulse);
  }
  return next;
}
