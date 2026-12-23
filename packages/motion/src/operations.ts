import type { Dynamics } from "./dynamics.js";
import { HistoryConflict, type Edit, type edit } from "./edit.js";
import { replaceRules, type ReadSample, type Roster } from "./groups.js";
import type { Sheet } from "./layout.js";
import { RuleConflict } from "./rules.js";

// [LAW:single-enforcer] Live edits, historical edits and experiments
// resolve ownership and perform the same ordered physical operations.
export function applyEdit<K extends string>(
  physical: Dynamics<K, Sheet>,
  base: Roster<K>,
  now: number,
  commands: ReturnType<typeof edit<K>>,
  read: ReadSample,
  replay?: Edit,
) {
  const { changes, actions } = commands;
  let next: Roster<K>;
  try {
    next = replaceRules(base, changes, read);
    if (next !== base) physical.configure(now, next.claims);
  } catch (cause) {
    if (replay && cause instanceof RuleConflict)
      throw new HistoryConflict(replay, cause.key, cause);
    throw cause;
  }
  for (const action of actions) {
    try {
      if ("flow" in action)
        physical.transfer(now, action.key, action.flow, action.admission);
      else physical.kick(now, action.key, action.point, action.impulse);
    } catch (error) {
      if (replay) throw new HistoryConflict(replay, action.key, error);
      throw error;
    }
  }
  return next;
}
