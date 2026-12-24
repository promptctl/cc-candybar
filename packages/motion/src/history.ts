import { MotionError, failure, type Stop } from "./contract.js";
import type { Dynamics } from "./dynamics.js";
import { edit, type Checkpoint, type Editor } from "./edit.js";
import type { MaterialFit } from "./geometry.js";
import type { ReadSample, Roster, groups } from "./groups.js";
import { save, type State } from "./fork.js";
import { applyEdit } from "./operations.js";
import type { Sheet } from "./layout.js";

type Solver<K> = Dynamics<K, Sheet>;
type Layout<K> = MaterialFit<K, Sheet>;

interface Host<K> {
  update<T>(change: (now: number) => T): T;
  layout(): Layout<K>;
  live(): Solver<K>;
  version(): number;
  publish(next: Solver<K>): void;
}

// [LAW:one-source-of-truth] A recording holds only commit boundaries.
// Moving the cursor exchanges one saved state for the current state. No
// pointer, stream, selector or solver step needs to be played a second time.
function journal<K>(limit: number, maxBytes: number) {
  const past: Array<State<K>> = [];
  const future: Array<State<K>> = [];
  let bytes = 0;

  function reset() {
    past.length = future.length = bytes = 0;
  }

  // Discard a prefix at once. Growing a world may require more room for
  // the return trip than the state being restored occupied.
  function trim(stack: Array<State<K>>) {
    let count = 0;
    while (
      count < stack.length &&
      (bytes > maxBytes || stack.length - count >= limit)
    )
      bytes -= stack[count++]!.physics.byteLength;
    if (count) stack.splice(0, count);
  }

  function store(state: State<K>, destination: Array<State<K>>) {
    bytes += state.physics.byteLength;
    trim(past);
    trim(future);
    destination.push(state);
  }

  function requireSpace(state: State<K>) {
    if (state.physics.byteLength > maxBytes)
      throw new MotionError("Snapshot exceeds the recording byte limit");
  }

  return {
    reset,
    past,
    future,
    push(state: State<K>) {
      requireSpace(state);
      for (const entry of future) bytes -= entry.physics.byteLength;
      future.length = 0;
      store(state, past);
    },
    exchange(from: Array<State<K>>, to: Array<State<K>>, current: State<K>) {
      requireSpace(current);
      bytes -= from.pop()!.physics.byteLength;
      store(current, to);
    },
  };
}

export function history<K extends string>(
  host: Host<K>,
  rules: ReturnType<typeof groups<K>>,
) {
  const saved = new WeakMap<Checkpoint<K>, State<K>>();
  let log: ReturnType<typeof journal<K>> | undefined;
  function reset() {
    log?.reset();
  }
  function capture(now: number): State<K> {
    return { physics: host.live().capture(now), rules: rules.current() };
  }

  function attempt(
    before: State<K>,
    run: (
      physical: Solver<K>,
      base: Roster<K>,
      read: ReadSample,
    ) => {
      rules: Roster<K>;
      accept: Stop;
    },
    rebase?: number,
  ) {
    const physical = before.physics.open(rebase);
    const inputs = rules.stage();
    const version = host.version();
    let retire: Stop;
    try {
      const next = run(physical, before.rules, inputs.read);
      const adopt = inputs.prepare(next.rules);
      // A subscription can deliver another edit or impulse synchronously.
      // The draft predates that input and cannot replace its result.
      host.layout();
      if (version !== host.version())
        throw new MotionError("Motion changed during input registration");
      // A spring belongs to a particular live hand. Restoring a previous
      // pull after release would create a force nobody could let go of.
      const held = host.live().heldGrips();
      for (const id of physical.heldGrips())
        if (!held.has(id))
          throw new MotionError("A saved grip has been released");
      next.accept();
      retire = adopt();
    } catch (error) {
      physical.dispose();
      if (error instanceof MotionError) throw error;
      throw failure("Cannot apply physical edit", error);
    } finally {
      inputs.dispose();
    }
    try {
      host.publish(physical);
    } finally {
      retire();
    }
  }

  // [LAW:single-enforcer] Explicit restore and both cursor directions
  // use the same layout, live owner, reading and grip checks. The stack
  // changes only when the private world is ready to publish.
  function restore(state: State<K>, accept: (now: number) => void) {
    const current = host.layout();
    const { installed } = rules.current();
    if (
      state.rules.installed.size !== installed.size ||
      [...installed.keys()].some((owner) => !state.rules.installed.has(owner))
    )
      throw new MotionError("Checkpoint requires its original installations");
    host.update((now) =>
      attempt(
        state,
        (physical, base) => {
          physical.reconcile(current);
          return { rules: base, accept: () => accept(now) };
        },
        now,
      ),
    );
  }

  const editor: Editor<K> = {
    record({ limit, maxBytes = 8 * 1024 * 1024 }) {
      host.layout();
      if (log) throw new MotionError("Already recording this world");
      if (![limit, maxBytes].every((n) => Number.isSafeInteger(n) && n > 0))
        throw new MotionError("Expected positive integer recording limits");
      const active = journal<K>(limit, maxBytes);
      log = active;
      const { past, future } = active;
      function move(from: Array<State<K>>, to: Array<State<K>>) {
        if (log !== active) throw new MotionError("Recording disposed");
        const state = from.at(-1);
        if (!state)
          throw new MotionError("No recorded commit in that direction");
        restore(state, (now) => {
          if (log !== active) throw new MotionError("Recording disposed");
          active.exchange(from, to, capture(now));
        });
      }
      return {
        get canUndo() {
          return past.length > 0;
        },
        get canRedo() {
          return future.length > 0;
        },
        undo() {
          move(past, future);
        },
        redo() {
          move(future, past);
        },
        dispose() {
          if (log !== active) return;
          reset();
          log = undefined;
        },
      };
    },
    commit(first, ...rest) {
      host.layout();
      const commands = edit([first, ...rest]);
      host.update((now) => {
        const before = capture(now);
        attempt(before, (physical, base, read) => {
          const next = applyEdit(physical, base, now, commands, read);
          return {
            rules: next,
            accept() {
              log?.push(before);
            },
          };
        });
      });
    },
    checkpoint() {
      host.layout();
      return save(saved, host.update(capture));
    },
    restore(checkpoint) {
      const state = saved.get(checkpoint);
      if (!state)
        throw new MotionError("Checkpoint disposed or owned by another world");
      restore(state, reset);
    },
  };

  return {
    editor,
    reset,
    dispose() {
      reset();
      log = undefined;
    },
  };
}
