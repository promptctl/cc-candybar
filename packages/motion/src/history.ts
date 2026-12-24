import { MotionError, failure, type Stop, type Vec } from "./contract.js";
import type { Attachment, Attachments, Dynamics } from "./dynamics.js";
import {
  HistoryConflict,
  edit,
  identify,
  type Checkpoint,
  type Edit,
  type Editor,
} from "./edit.js";
import type { MaterialFit, MaterialPoint } from "./geometry.js";
import {
  liveChange,
  recorded,
  type ReadSample,
  type Roster,
  type Samples,
  type groups,
} from "./groups.js";
import { save, type State } from "./fork.js";
import { applyEdit } from "./operations.js";
import { units } from "./time.js";
import type { Sheet } from "./layout.js";
import { RuleConflict, changedPlacements, type Owner } from "./rules.js";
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

// [LAW:no-ambient-temporal-coupling] A display drains contacts and caps
// elapsed time. Replay those boundaries without delivering a single frame.
type Input<K> =
  | { kind: "edit"; edit: ReturnType<typeof edit<K>> }
  | {
      kind: "pull";
      key: K;
      portion: number;
      grip: symbol;
      start?: Vec;
      target?: Vec;
    }
  | {
      kind: "push";
      keys: readonly K[];
      impulse: Impulse;
      skipped: readonly K[];
    };

type Ends<K> = readonly [Attachment<K>, Attachment<K>];
type Bindings<K> = ReadonlyArray<{
  readonly owner: Owner;
  readonly pair: string;
  readonly ends: Ends<K>;
  readonly continuing: boolean;
}>;

function sameEnd<K>(a: Attachment<K>, b: Attachment<K>) {
  return (
    a.key === b.key &&
    a.on?.admission === b.on?.admission &&
    a.on?.interval[0] === b.on?.interval[0] &&
    a.on?.interval[1] === b.on?.interval[1]
  );
}

// [LAW:single-enforcer] The owner and unordered point pair identify a
// spring. Only the solver knows if both points stayed on the same pieces.
function continues<K>(
  before: Attachments<K>,
  owner: Owner,
  pair: string,
  ends: Ends<K>,
) {
  const prior = before.get(owner)?.get(pair);
  return !!prior && sameEnd(prior[0], ends[0]) && sameEnd(prior[1], ends[1]);
}

function bindings<K>(
  before: Attachments<K>,
  after: Attachments<K>,
): Bindings<K> {
  const result: Array<Bindings<K>[number]> = [];
  for (const [owner, owned] of after)
    for (const [pair, ends] of owned)
      result.push({
        owner,
        pair,
        ends,
        continuing: continues(before, owner, pair, ends),
      });
  return result;
}

interface Placements<K> {
  readonly changed: readonly K[];
  readonly admissions: ReadonlyMap<K, symbol>;
}

function placements<K>(
  physical: Solver<K>,
  now: number,
  base: Roster<K>,
  next: Roster<K>,
): Placements<K> | undefined {
  if (base === next) return;
  return {
    changed: changedPlacements(base.claims, next.claims),
    admissions: physical.admissions(now),
  };
}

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
    hit?: { at: ControlPoint | number; interval: Vec };
  }>;
  readonly bound: Bindings<K>;
  readonly placements?: Placements<K>;
}

// [LAW:one-source-of-truth] Each event that can bind a connection keeps
// what it did when first accepted, even across successive Undo and Redo.
type Change<K> =
  | {
      kind: "rules";
      now: number;
      apply: ReturnType<typeof liveChange<K>>;
      bound: Bindings<K>;
      placements: Placements<K> | undefined;
    }
  | {
      kind: "refit";
      now: number;
      layout: Layout<K>;
      admission: symbol;
      bound: Bindings<K>;
    }
  | Accepted<K>;

type Event<K> =
  | { kind: "sample"; now: number }
  | { kind: "pause"; now: number }
  | { kind: "resume"; now: number }
  | Change<K>;

interface Entry<K> {
  readonly before: State<K>;
  readonly events: Array<Event<K>>;
  at: number;
}

// [LAW:effects-at-boundaries] Only physical facts enter the private solver.
// Reuse the accepted group choices. Do not resample a selector, send a
// broadcast to peer worlds, or restore an old binding to an action.
export function history<K extends string>(
  host: Host<K>,
  rules: ReturnType<typeof groups<K>>,
) {
  const saved = new WeakMap<Checkpoint<K>, State<K>>();
  let log:
    | {
        window: number;
        entries: Array<Entry<K>>;
        held: Map<Edit, number>;
        onGesture?: (edit: Edit, key: K) => void;
      }
    | undefined;

  function reset() {
    if (!log) return;
    log.entries.length = 0;
    log.held.clear();
  }

  function expire(now: number) {
    if (!log) return;
    const { entries, held } = log;
    while (entries.length && units(now - entries[0]!.at) > log.window) {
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

  // A later entry can still contain the tail of an expired drag.
  // Only its first pull can supply the before-state for Undo.
  function locate(entries: Array<Entry<K>>, id: Edit) {
    const index = entries.findIndex(({ events }) =>
      events.some(
        (e) =>
          e.kind === "input" &&
          e.id === id &&
          (e.input.kind !== "pull" || e.input.start !== undefined),
      ),
    );
    if (index < 0) throw new MotionError("Edit unavailable in this recording");
    return index;
  }

  // [LAW:one-source-of-truth] A key locates a placement. Its admission
  // distinguishes a reclaimed sheet from new matter at that placement. A
  // strike, transfer or grip depends on its target before the edit runs.
  function accepted(
    now: number,
    input: Input<K>,
    id = identify(),
    samples = rules.current().samples,
    bound: Bindings<K> = [],
    placements?: Placements<K>,
  ): Accepted<K> {
    const remembered = [];
    const live = host.live();
    function remember(key: K, at?: ControlPoint | number) {
      const admission = live.identity(key, now);
      const hit =
        at === undefined
          ? undefined
          : { at, interval: live.intervalAt(key, at) };
      return { key, admission, hit };
    }
    if (input.kind === "push") {
      for (const key of input.keys) remembered.push(remember(key));
    } else if (input.kind === "pull") {
      if (input.start) remembered.push(remember(input.key, input.portion));
    } else {
      for (const action of input.edit.actions)
        remembered.push(
          remember(action.key, "point" in action ? action.point : undefined),
        );
    }
    return {
      kind: "input",
      now,
      id,
      input,
      enabled: true,
      targets: remembered,
      samples,
      bound,
      placements,
    };
  }

  function requireTargets(physical: Solver<K>, event: Accepted<K>) {
    for (const { key, admission, hit } of event.targets) {
      try {
        if (physical.identity(key, event.now) !== admission)
          throw new MotionError("Material lifetime changed");
        if (hit) {
          const [left, right] = physical.intervalAt(key, hit.at);
          if (left !== hit.interval[0] || right !== hit.interval[1])
            throw new MotionError("The input would hit a different piece");
        }
      } catch (cause) {
        throw new HistoryConflict(event.id, key, cause);
      }
    }
  }

  // [LAW:one-source-of-truth] Only a spring continuing in BOTH histories
  // can be tuned without binding it. Either history may be the one where
  // this input moved or installed it. An absent spring binds nothing.
  function requireBindings(
    physical: Solver<K>,
    before: Attachments<K>,
    evidence: Bindings<K>,
    dependent: Edit | null,
  ) {
    const after = physical.attachments();
    for (const { owner, pair, ends: original, continuing } of evidence) {
      const ends = after.get(owner)?.get(pair);
      if (!ends || (continuing && continues(before, owner, pair, ends)))
        continue;
      for (const i of [0, 1] as const) {
        if (sameEnd(original[i], ends[i])) continue;
        const { key } = ends[i];
        throw new HistoryConflict(
          dependent,
          key,
          new MotionError(
            `The connection would act on other material of ${key}`,
          ),
        );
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
    if (input.kind === "pull") {
      const { key, portion, start, target, grip } = input;
      const hand = start
        ? physical.pick({ key, portion, at: start }, grip)
        : physical.grip(key, portion, grip);
      if (!hand && target && replay)
        throw new HistoryConflict(replay, key, new MotionError("Missing grip"));
      if (target) hand?.move(now, target);
      else hand?.release(now);
      return base;
    }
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
    return applyEdit(physical, base, now, input.edit, read, replay);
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

  // [LAW:single-enforcer] Commits, live choices and fits all run against
  // the draft. Compare their effects before publishing any of them.
  function replayChange(
    physical: Solver<K>,
    base: Roster<K>,
    event: Change<K>,
  ) {
    const { now, bound } = event;
    const before = bound.length ? physical.attachments() : undefined;
    const dependent = event.kind === "input" ? event.id : null;
    let next = base;
    if (event.kind === "input") {
      requireTargets(physical, event);
      next = apply(
        physical,
        base,
        now,
        event.input,
        recorded(event.samples, base.samples),
        event.id,
      );
    } else if (event.kind === "rules") {
      try {
        next = event.apply(base);
        physical.configure(now, next.claims);
      } catch (cause) {
        if (cause instanceof RuleConflict)
          throw new HistoryConflict(null, cause.key, cause);
        throw cause;
      }
    } else physical.fit(now, event.layout, event.admission);

    if (before) requireBindings(physical, before, bound, dependent);
    // A rule can be restated in one history and change a placement in
    // the other. Only keys affected in either history depend on material.
    if (event.kind !== "refit" && event.placements) {
      const keys = new Set([
        ...event.placements.changed,
        ...changedPlacements(base.claims, next.claims),
      ]);
      for (const key of keys)
        if (
          physical.identity(key, now) !== event.placements.admissions.get(key)
        )
          throw new HistoryConflict(
            dependent,
            key,
            new MotionError("Material lifetime changed"),
          );
    }
    return next;
  }

  function replay(entries: Array<Entry<K>>, selected: Edit, enabled: boolean) {
    const index = locate(entries, selected);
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
          else if (event.kind === "pause") physical.pause(event.now);
          else if (event.kind === "resume") physical.resume(event.now);
          else {
            if (event.kind === "input" && event.id === selected) {
              if (event.enabled === enabled)
                throw new MotionError("Edit already in that state");
              event = { ...event, enabled };
            }
            if (event.kind !== "input" || event.enabled)
              current = replayChange(physical, current, event);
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

  const record: Editor<K>["record"] = ({ seconds, onGesture }) => {
    host.layout();
    if (log) throw new MotionError("Already recording this world");
    const window = units(seconds * 1000);
    if (
      !Number.isFinite(seconds) ||
      !Number.isSafeInteger(window) ||
      !(window > 0)
    )
      throw new MotionError("Expected a positive history duration");
    const entries: Array<Entry<K>> = [];
    const held = new Map<Edit, number>();
    log = { window, entries, held, onGesture };
    function check(now: number) {
      if (log?.entries !== entries) throw new MotionError("Recording disposed");
      expire(now);
    }
    function change(id: Edit, enabled: boolean) {
      host.update((now) => {
        check(now);
        host.layout();
        replay(entries, id, enabled);
      });
    }
    return {
      undo: (id) => change(id, false),
      redo: (id) => change(id, true),
      retain(id): Stop {
        host.update(check);
        locate(entries, id);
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
  };

  // A press creates no physical load. Start recording with the first
  // effective pull, and date all its later targets alongside other edits.
  function gesture({ key, piece, at }: MaterialPoint<K>, grip: symbol) {
    const portion = piece[0];
    const hand = () => host.live().grip(key, portion, grip);
    let moved = false;
    const id = identify();
    return {
      get valid() {
        return !!hand();
      },
      move(now: number, target: Vec) {
        const before =
          log && !moved
            ? { physics: host.live().capture(), rules: rules.current() }
            : undefined;
        if (!hand()?.move(now, target)) return false;
        moved = true;
        if (log) {
          const event = accepted(
            now,
            {
              kind: "pull",
              key,
              portion,
              grip,
              target,
              start: before && at,
            },
            id,
          );
          if (before) {
            expire(now);
            // The retention window starts when the gesture completes.
            log.entries.push({ before, at: Infinity, events: [event] });
          } else append(event);
        }
        return true;
      },
      release(now: number) {
        const released = hand()?.release(now);
        if (log && moved) {
          const entry = log.entries.find(
            ({ events }) => events[0]?.kind === "input" && events[0].id === id,
          );
          const first = entry?.events[0];
          const end = accepted(now, { kind: "pull", key, portion, grip }, id);
          append(
            first?.kind === "input" ? { ...end, enabled: first.enabled } : end,
          );
          if (entry) {
            entry.at = now;
            const notify = log.onGesture;
            if (notify && first?.kind === "input" && first.enabled)
              return () => notify(id, key);
          }
        }
        return released;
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
          const event =
            log &&
            accepted(
              now,
              input,
              id,
              next.samples,
              bindings(host.live().attachments(), physical.attachments()),
              placements(physical, now, base, next),
            );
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
      host.layout();
      const physics = host.update((now) => host.live().capture(now));
      return save(saved, { physics, rules: rules.current() });
    },
    restore(checkpoint) {
      const current = host.layout();
      const state = saved.get(checkpoint);
      if (!state)
        throw new MotionError("Checkpoint disposed or owned by another world");
      // A reading may have returned to its saved value. The subscription
      // stage checks values. Only the actual installed owners can resume.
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
    gesture,
    suspension(now: number, kind: "pause" | "resume") {
      if (log) append({ kind, now });
    },
    configure(now: number, next: Roster<K>) {
      const physical = host.live();
      const before = log?.entries.length && physical.attachments();
      const changed = physical.configure(now, next.claims);
      if (before)
        append({
          kind: "rules",
          now,
          apply: liveChange(rules.current(), next),
          bound: bindings(before, physical.attachments()),
          placements: placements(physical, now, rules.current(), next),
        });
      return changed;
    },
    sample(now: number) {
      if (log) append({ kind: "sample", now });
    },
    fit(now: number, layout: Layout<K> | { kind: "retired" }) {
      const physical = host.live();
      const admission = Symbol("material admission");
      const before =
        log?.entries.length &&
        layout.kind === "refit" &&
        physical.attachments();
      physical.fit(now, layout, admission);
      if (layout.kind !== "refit") reset();
      else if (before)
        append({
          kind: "refit",
          now,
          admission,
          layout: { kind: "refit", members: layout.members },
          bound: bindings(before, physical.attachments()),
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
    },
  };
}
