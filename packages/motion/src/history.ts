import { MotionError, failure, type Stop, type Vec } from "./contract.js";
import type { Dynamics, Snapshot } from "./dynamics.js";
import {
  HistoryConflict,
  checkpointHandle,
  edit,
  identify,
  type Checkpoint,
  type Edit,
  type Editor,
  type Recording,
} from "./edit.js";
import { refit, type MaterialFit } from "./geometry.js";
import {
  replaceRules,
  type ReadSample,
  type Roster,
  type Samples,
  type groups,
} from "./groups.js";
import type { Sheet } from "./layout.js";
import { target } from "./rules.js";
import type { ControlPoint, Impulse } from "./values.js";

type Solver<K> = Dynamics<K, Sheet>;
type Layout<K> = MaterialFit<K, Sheet>;

interface Host<K> {
  update<T>(change: (now: number) => T): T;
  layout(): Layout<K>;
  live(): Solver<K>;
  version(): number;
  publish(next: Solver<K>): void;
}

interface State<K> {
  readonly physics: Snapshot<K, Sheet>;
  readonly rules: Roster<K>;
}

// [LAW:no-ambient-temporal-coupling] A display drains contacts and caps
// elapsed time. Replay those boundaries without delivering a single frame.
type Input<K> =
  | { kind: "edit"; edit: ReturnType<typeof edit<K>> }
  | {
      kind: "push";
      keys: readonly K[];
      impulse: Impulse;
      skipped: readonly K[];
    };
interface Accepted<K> {
  readonly kind: "input";
  readonly now: number;
  readonly id: Edit;
  readonly input: Input<K>;
  readonly enabled: boolean;
  readonly samples: Samples;
  readonly targets: ReadonlyArray<{
    key: K;
    admission: symbol | undefined;
    hit?: { at: ControlPoint; interval: Vec };
  }>;
}

type Event<K> =
  | { kind: "sample"; now: number }
  | { kind: "refit"; now: number; layout: Layout<K>; admission: symbol }
  | Accepted<K>;

interface Entry<K> {
  readonly before: State<K>;
  readonly events: Array<Event<K>>;
  readonly at: number;
}

function matches<K>(a: Layout<K>, b: Layout<K>) {
  if (a.members.size !== b.members.size) return false;
  for (const [key, prior] of a.members) {
    const next = b.members.get(key);
    if (prior.status !== next?.status) return false;
    if (
      prior.status === "fitted" &&
      next.status === "fitted" &&
      refit(prior.sheet, next.sheet) !== "ink"
    )
      return false;
  }
  return true;
}

// [LAW:effects-at-boundaries] Only physical facts enter the private solver.
// Reuse the accepted group choices. Do not resample a selector, send a
// broadcast to peer worlds, or restore an old binding to an action.
export function history<K extends string>(
  host: Host<K>,
  rules: ReturnType<typeof groups<K>>,
) {
  let saved = new WeakMap<Checkpoint<K>, State<K> & { layout: Layout<K> }>();
  let log:
    | { window: number; entries: Array<Entry<K>>; held: Map<Edit, number> }
    | undefined;

  function reset() {
    if (!log) return;
    log.entries.length = 0;
    log.held.clear();
  }

  function expire(now: number) {
    if (!log) return;
    const { entries, held } = log;
    while (entries.length && entries[0]!.at < now - log.window) {
      if (entries[0]!.events.some((e) => e.kind === "input" && held.has(e.id)))
        break;
      entries.shift();
    }
  }

  function append(event: Event<K>) {
    if (!log) return;
    expire(event.now);
    log.entries.at(-1)?.events.push(event);
  }

  // [LAW:one-source-of-truth] A key locates a placement. Its admission
  // distinguishes a reclaimed sheet from new matter at that placement.
  function accepted(
    now: number,
    input: Input<K>,
    id = identify(),
    samples = rules.current().samples,
  ): Accepted<K> {
    const targets = [];
    const live = host.live();
    function remember(key: K, at?: ControlPoint) {
      const admission = live.identity(key, now);
      const hit = at && { at, interval: live.intervalAt(key, at) };
      return { key, admission, hit };
    }
    if (input.kind === "push") {
      for (const key of input.keys) targets.push(remember(key));
    } else {
      for (const action of input.edit.actions)
        targets.push(
          remember(action.key, "point" in action ? action.point : undefined),
        );
      for (const change of input.edit.changes) {
        const previous = rules.current().installed.get(change.installation)!;
        for (const rule of previous) targets.push(remember(target(rule)));
        for (const rule of change.rules) targets.push(remember(target(rule)));
      }
    }
    return { kind: "input", now, id, input, enabled: true, targets, samples };
  }

  function requireTargets(physical: Solver<K>, event: Accepted<K>) {
    for (const { key, admission, hit } of event.targets) {
      try {
        if (physical.identity(key, event.now) !== admission)
          throw new MotionError("Material lifetime changed");
        if (hit) {
          const [left, right] = physical.intervalAt(key, hit.at);
          if (left !== hit.interval[0] || right !== hit.interval[1])
            throw new MotionError("The strike would hit a different piece");
        }
      } catch (cause) {
        throw new HistoryConflict(event.id, key, cause);
      }
    }
  }

  function apply(
    physical: Solver<K>,
    base: Roster<K>,
    now: number,
    input: Input<K>,
    read: ReadSample,
    replay?: Edit,
  ) {
    if (input.kind === "push") {
      // [LAW:one-source-of-truth] Removing a pin can admit a previously
      // skipped push. Only losing a previously moving target is a conflict.
      const missed = physical.push(now, input.keys, input.impulse);
      const lost = missed.find((key) => !input.skipped.includes(key));
      if (lost !== undefined && replay)
        throw new HistoryConflict(
          replay,
          lost,
          new MotionError("Missing moving support"),
        );
      return base;
    }
    const { changes, actions } = input.edit;
    const next = replaceRules(base, changes, read);
    if (next !== base) physical.configure(now, next.claims);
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

  function replay(entries: Array<Entry<K>>, selected: Edit, enabled: boolean) {
    const index = entries.findIndex((entry) =>
      entry.events.some((e) => e.kind === "input" && e.id === selected),
    );
    if (index < 0) throw new MotionError("Edit unavailable in this recording");
    const branch = entries.slice(index);
    const first = branch[0]!;
    attempt(first.before, (physical, base) => {
      let current = base;
      const rebuilt = branch.map(({ at, events }, i) => {
        const before =
          i === 0
            ? first.before
            : { physics: physical.capture(), rules: current };
        const next = events.map((event) => {
          if (event.kind === "sample") physical.sample(event.now);
          else if (event.kind === "refit")
            physical.fit(event.now, event.layout, event.admission);
          else {
            if (event.id === selected) {
              if (event.enabled === enabled)
                throw new MotionError("Edit already in that state");
              event = { ...event, enabled };
            }
            if (event.enabled) {
              requireTargets(physical, event);
              const { samples } = event;
              current = apply(
                physical,
                current,
                event.now,
                event.input,
                (source) => {
                  const sample =
                    samples.get(source) ?? current.samples.get(source);
                  if (!sample)
                    throw new MotionError("Missing recorded reading");
                  return sample;
                },
                event.id,
              );
            }
          }
          return event;
        });
        return { before, at, events: next };
      });
      return {
        rules: current,
        accept() {
          entries.splice(index, branch.length, ...rebuilt);
        },
      };
    });
  }

  function record({ seconds }: { seconds: number }): Recording {
    host.layout();
    if (log) throw new MotionError("Already recording this world");
    if (!Number.isFinite(seconds * 1000) || !(seconds > 0))
      throw new MotionError("Expected a positive history duration");
    const entries: Array<Entry<K>> = [];
    const held = new Map<Edit, number>();
    log = { window: seconds * 1000, entries, held };
    function check(now: number) {
      if (log?.entries !== entries) throw new MotionError("Recording disposed");
      host.layout();
      expire(now);
    }
    function change(id: Edit, enabled: boolean) {
      host.update((now) => {
        check(now);
        replay(entries, id, enabled);
      });
    }
    return {
      undo: (id) => change(id, false),
      redo: (id) => change(id, true),
      retain(id): Stop {
        host.update(check);
        if (
          !entries.some((entry) =>
            entry.events.some((e) => e.kind === "input" && e.id === id),
          )
        )
          throw new MotionError("Edit unavailable in this recording");
        held.set(id, (held.get(id) ?? 0) + 1);
        let active = true;
        return () => {
          if (!active) return;
          active = false;
          const count = held.get(id);
          if (count && count > 1) held.set(id, count - 1);
          else held.delete(id);
        };
      },
      dispose() {
        if (log?.entries !== entries) return;
        reset();
        log = undefined;
      },
    };
  }

  const editor: Editor<K> = {
    record,
    commit(first, ...rest) {
      host.layout();
      const input: Input<K> = { kind: "edit", edit: edit([first, ...rest]) };
      const id = identify();
      host.update((now) => {
        const before = {
          physics: host.live().capture(),
          rules: rules.current(),
        };
        attempt(before, (physical, base, read) => {
          const next = apply(physical, base, now, input, read);
          const event = log && accepted(now, input, id, next.samples);
          return {
            rules: next,
            accept() {
              if (!log || !event) return;
              expire(now);
              log.entries.push({
                before,
                at: now,
                events: [event],
              });
            },
          };
        });
      });
      return id;
    },
    checkpoint() {
      const { members, kind } = host.layout();
      const physics = host.update((now) => {
        const copy = host.live().capture().open();
        try {
          copy.elapse(now);
          return copy.capture();
        } finally {
          copy.dispose();
        }
      });
      const handle = checkpointHandle<K>((item) => saved.delete(item));
      saved.set(handle, {
        layout: { members, kind },
        physics,
        rules: rules.current(),
      });
      return handle;
    },
    restore(checkpoint) {
      const current = host.layout();
      const state = saved.get(checkpoint);
      if (!state)
        throw new MotionError("Checkpoint disposed or owned by another world");
      if (
        state.rules.bindings !== rules.current().bindings ||
        !matches(state.layout, current)
      )
        throw new MotionError(
          "Checkpoint requires its original bindings and layout",
        );
      host.update((now) =>
        attempt(
          state,
          (physical, base) => {
            physical.fit(now, { kind: "refit", members: current.members });
            return { rules: base, accept: reset };
          },
          now,
        ),
      );
    },
  };

  return {
    editor,
    reset,
    sample(now: number) {
      if (log) append({ kind: "sample", now });
    },
    fit(
      now: number,
      layout: Layout<K> | { kind: "retired" },
      admission: symbol,
    ) {
      if (layout.kind !== "refit") reset();
      else if (log)
        append({
          kind: "refit",
          now,
          admission,
          layout: { kind: "refit", members: layout.members },
        });
    },
    delivered(
      now: number,
      keys: readonly K[],
      impulse: Impulse,
      skipped: readonly K[],
    ) {
      if (log) append(accepted(now, { kind: "push", keys, impulse, skipped }));
    },
    direct(now: number, key: K, at: ControlPoint, impulse: Impulse) {
      if (log)
        append(
          accepted(now, {
            kind: "edit",
            edit: { changes: [], actions: [{ key, point: at, impulse }] },
          }),
        );
    },
    dispose() {
      reset();
      log = undefined;
      saved = new WeakMap();
    },
  };
}
