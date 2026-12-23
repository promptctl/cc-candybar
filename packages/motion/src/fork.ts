import { MotionError, failure } from "./contract.js";
import type { Dynamics, Snapshot } from "./dynamics.js";
import { checkpointHandle, edit, type Checkpoint, type Fork } from "./edit.js";
import { recorded, type Roster, type ReadSample } from "./groups.js";
import type { Sheet } from "./layout.js";
import { applyEdit } from "./operations.js";
import { units } from "./time.js";

export interface State<K> {
  readonly physics: Snapshot<K, Sheet>;
  readonly rules: Roster<K>;
}

// [LAW:effects-at-boundaries] The handle owns its saved instant independently
// of the host's lifetime. Only that host's map can authorize a live restore.
export function save<K extends string>(
  saved: WeakMap<Checkpoint<K>, State<K>>,
  state: State<K>,
) {
  const handle = checkpointHandle<K>(
    (key) => {
      const start = saved.get(key);
      if (!start) throw new MotionError("Checkpoint disposed");
      return fork(start);
    },
    (key) => saved.delete(key),
  );
  saved.set(handle, state);
  return handle;
}

interface Branch<K> {
  physics: Dynamics<K, Sheet>;
  rules: Roster<K>;
  readonly read: ReadSample;
}

function fork<K extends string>(start: State<K>): Fork<K> {
  const physics = start.physics.open(0);
  try {
    // Charge the outstanding display interval once, under the original cap.
    // The caller advances the continuation explicitly from that instant.
    physics.elapse(0);
  } catch (error) {
    physics.dispose();
    throw error;
  }
  let now = 0;
  let branch: Branch<K> | undefined = {
    physics,
    rules: start.rules,
    read: recorded(start.rules.samples),
  };

  function active() {
    if (!branch) throw new MotionError("Fork disposed");
    return branch;
  }

  return {
    commit(first, ...rest) {
      const current = active();
      const commands = edit([first, ...rest]);
      const next = current.physics.capture().open();
      try {
        current.rules = applyEdit(
          next,
          current.rules,
          now,
          commands,
          current.read,
        );
      } catch (cause) {
        next.dispose();
        if (cause instanceof MotionError) throw cause;
        throw failure("Cannot apply physical edit", cause);
      }
      current.physics.dispose();
      current.physics = next;
    },
    advance(seconds) {
      const current = active();
      const next = now + seconds * 1000;
      if (
        !Number.isFinite(seconds) ||
        seconds < 0 ||
        !Number.isSafeInteger(units(next))
      )
        throw new MotionError(
          "Expected a finite nonnegative duration in seconds",
        );
      const { observation } = current.physics.sample(next, "explicit");
      now = next;
      return observation;
    },
    dispose() {
      branch?.physics.dispose();
      branch = undefined;
    },
  };
}
