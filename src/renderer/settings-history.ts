// [LAW:one-source-of-truth] The one undo history over every settings change a
// session makes: a session's history holds whatever its clicks changed,
// wherever the change landed: a session pick, a config-file write, a
// structural edit, a reset.
//
// A STEP is one click. Its changes are recorded by the Journal the verb table
// opens around every top-level handler (src/renderer/verbs/index.ts), so a
// durable write and the session pick it releases are one step, undone
// together, exactly as they were made together.
//
// Another session's write to a file this session also wrote is not in this
// session's history, and undo never reaches it. Undo and redo apply a change
// only while its target still reads as the state the change promised to step
// from: a session pick is checked here, and a file's settings by the host,
// which refuses a change whose setting moved (src/config/config-changes.ts).
// A target changed since by anything else (another session's click, a hand
// edit) makes every change this session holds for that target unreachable,
// because each of them chains through the state that is gone. So the step
// refuses loudly, applies nothing, and drops those changes from both stacks.
// The session's other changes stay steppable.
//
// [LAW:no-ambient-temporal-coupling] A click lands whole or not at all. Its
// session writes are held in its journal, which it reads its own through, and
// its config writes are changes the host performs after its turn. The
// journal's commit is the click's consequence: the held writes reach the store
// and the history moves together. It runs once the click's changes land, or
// at once for a click that made none, and never for a click whose changes the
// host refused.

import { observable, runInAction } from "mobx";
import { pickedThrough, recordingView } from "./session-state";
import { type SessionStateRW } from "../renderer-interface/session-state";
import { BadVerbArgs } from "../daemon/foundations/verb-error";
import { type SessionId } from "../daemon/foundations/session-id";
import {
  type Change,
  type LayerTarget,
  type Step,
  type SessionHistory,
  holdsNothing,
  withoutRetiredChanges,
} from "../renderer-interface/history-storage";
import { isUndoStepKey } from "../config/session-key";
import {
  addressText,
  applyChanges,
  invertChanges,
  type Change as ConfigChange,
} from "../config/config-changes.js";
import {
  preparedFile,
  requireLayerText,
  type ConfigWrites,
  type PreparedFile,
} from "./config-writes.js";
import { contentOfText, type LayerContent } from "../config/config-snapshot.js";
import type { StoreWrite } from "../renderer-interface/stored-state.js";
import { digestOf } from "../utils/plain.js";
import { StoredMoves } from "./stored-moves.js";

// What the settings menu shows: how many steps undo and redo can take.
export interface HistoryDepth {
  readonly undo: number;
  readonly redo: number;
  // How many config files differ from when edit mode opened; 0 when edit
  // mode is closed or none does. Its drafts are the save cell's own count.
  readonly sinceEdit: number;
}

export const EMPTY_HISTORY_DEPTH: HistoryDepth = {
  undo: 0,
  redo: 0,
  sinceEdit: 0,
};

// [LAW:carrying-cost] A step holds what its click changed: a setting's text
// each way for most clicks, and the file's text each way only for a click
// whose diff is the whole document (see `Change` in history-storage.ts), as
// often as its config is replaced whole. So a session's history is bounded in
// steps.
// [LAW:single-enforcer] Each session's on its own: which sessions there are
// is the host's to decide, and a bound across sessions would remove one
// session's history for another's.
const MAX_STEPS = 50;

const EMPTY: SessionHistory = { past: [], future: [] };

// Where a click's config writes go: changes its turn returns
// (src/renderer/config-writes.ts).
// [LAW:single-enforcer] `prove` is the gate every click's write passes: the
// text loads as the file it is written to, between the files as `read` gives
// them, or the click is refused.
// `roleOf` and `pathOf` name a file of the click's chain by its role and back.
export type ConfigFiles = Pick<
  ConfigWrites,
  "land" | "read" | "roleOf" | "pathOf"
> & {
  readonly prove: (
    file: string,
    text: string | null,
    read: (file: string) => LayerContent,
  ) => void;
};

// Records one click's changes. Handlers write through `sessionState` (which
// records settings keys once they are written, and holds every write until
// `commit`) and report their config-file writes through `file`. `undo`,
// `redo` step the session's history in the same click, each
// first making what the click changed so far a step of its own, so one click
// behaves exactly as the same clicks made one at a time; each returns the
// step it restored. `commit` is the click's consequence.
export interface Journal {
  readonly writtenFile: string | undefined;
  readonly sessionState: SessionStateRW;
  file(
    sessionId: SessionId,
    file: string,
    before: string | null,
    after: string | null,
  ): void;
  undo(sessionId: SessionId): Step;
  redo(sessionId: SessionId): Step;
  writes(sessionId: SessionId): ReadonlyMap<string, string | null>;
  // [LAW:no-ambient-temporal-coupling] The session writes it landed, handed
  // back as a value, so no reader asks for them after they are gone.
  commit(): ClickWrites;
}

export type ClickWrites = ReadonlyMap<
  SessionId,
  ReadonlyMap<string, string | null>
>;

// A change as the click makes it: what it touched and the two states it
// steps between, from the click's first read to its last write. A layer's are
// the file's texts, which the step records as the changes between them
// (`recorded`) once the click is over.
type Noted =
  | Extract<Change, { kind: "session" }>
  | (LayerTarget & { readonly prepared: PreparedFile });

// A click's pending changes, keyed by what each touched, so a click that
// writes one target twice records one change from its first `before` to its
// last `after`.
type Pending = Map<SessionId, Map<string, Noted>>;
type LayerChange = Extract<Change, { kind: "layer" }>;

// [LAW:one-type-per-behavior] What a change's target is called, asked of its
// kind once: the key that identifies it, and how a message names it.
const targetOf = (c: Change | Noted) =>
  c.kind === "session"
    ? { identity: `session:${c.key}`, what: `session setting "${c.key}"` }
    : { identity: `layer:${c.role}:${c.digest}`, what: `the ${c.role} layer` };
const identity = (c: Change | Noted): string => targetOf(c).identity;

// [LAW:one-source-of-truth] A layer's change, as the step keeps it: the diff
// between the click's two texts, so a step holds only what the click changed.
const recorded = (noted: Noted): Change => {
  if (noted.kind === "session") return noted;
  const { prepared, ...target } = noted;
  return { ...target, changes: prepared.changes() };
};

export class SettingsHistory {
  // [LAW:no-ambient-temporal-coupling] Observable, so a view's payload over a
  // session's depth (`↶`/`↷`) is recomputed in the turn a step lands — a
  // refused `↶` that drops steps included, which moves no pick. Per key, so
  // one session's click recomputes no other session's payload.
  private readonly held = observable.map<SessionId, SessionHistory>(undefined, {
    deep: false,
  });

  private readonly moved = new StoredMoves();

  constructor(private readonly sessionState: SessionStateRW) {}

  // [LAW:one-source-of-truth] A session's history as the host hands it in,
  // held to the bounds every step is, which replaces whatever was held of
  // it. What the bounds change is told to the host.
  take(sessionId: SessionId, history: SessionHistory | null): void {
    const kept = this.hold(sessionId, history ?? EMPTY);
    if (history !== null && (kept !== history || holdsNothing(kept)))
      this.moved.put(sessionId);
  }

  // What the host has not yet been told: each session whose history moved, as
  // it now stands (null for one gone), in the order they last moved.
  drain(): StoreWrite[] {
    return this.moved.drain(
      (key): StoreWrite => ({
        kind: "put",
        store: "settings-history",
        key,
        value: this.outliving(key),
      }),
    );
  }

  // [LAW:single-enforcer] What the host keeps of a session's history is what
  // a load of its file keeps, so the file never holds a draft's step.
  private outliving(sessionId: SessionId): SessionHistory | null {
    const history = this.held.get(sessionId);
    if (history === undefined) return null;
    const outlives = withoutRetiredChanges(history);
    return outlives.kind === "ok" ? outlives.value.value : null;
  }

  depth(sessionId: SessionId): HistoryDepth {
    const { past, future } = this.history(sessionId);
    return {
      undo: past.length,
      redo: future.length,
      sinceEdit: 0,
    };
  }

  history(sessionId: SessionId): SessionHistory {
    return this.held.get(sessionId) ?? EMPTY;
  }

  begin(files: ConfigFiles): Journal {
    const held = heldWrites(this.sessionState);
    // Each session's history as this click leaves it.
    const working = new Map<SessionId, SessionHistory>();
    // Only a layer's change is revised, to the file as the click lands it.
    const revised = new Map<LayerChange, () => LayerChange>();
    const current = (change: LayerChange) => revised.get(change)?.() ?? change;
    let writtenFile: string | undefined;
    const click: Click = {
      revised,
      current,
      held,
      files: {
        ...files,
        land: (file, before, after) => {
          writtenFile = file;
          return files.land(file, before, after);
        },
      },
      historyOf: (sessionId) =>
        working.get(sessionId) ?? this.history(sessionId),
      move: (sessionId, history) => working.set(sessionId, history),
    };
    const pending: Pending = new Map();
    const note = (sessionId: SessionId, change: Noted): void => {
      const changes = pending.get(sessionId) ?? new Map<string, Noted>();
      const earlier = changes.get(identity(change));
      changes.set(
        identity(change),
        change.kind === "session" && earlier?.kind === "session"
          ? { ...change, before: earlier.before }
          : change,
      );
      pending.set(sessionId, changes);
    };
    const sessionState = recordingView(
      held,
      isUndoStepKey,
      (sessionId, key, before, after) => {
        note(sessionId, { kind: "session", key, before, after });
      },
    );
    const step = (): void => {
      for (const [sessionId, pendingChanges] of pending) {
        const changes = [...pendingChanges.values()]
          .map(recorded)
          .filter((c) =>
            c.kind === "session" ? c.before !== c.after : c.changes.length > 0,
          );
        if (changes.length > 0)
          click.move(sessionId, {
            past: [...click.historyOf(sessionId).past, changes],
            future: [],
          });
      }
      pending.clear();
    };
    return {
      sessionState,
      get writtenFile() {
        return writtenFile;
      },
      writes: held.writes,
      file: (sessionId, file, before, after) => {
        const target = {
          kind: "layer" as const,
          role: files.roleOf(file),
          digest: digestOf(file),
        };
        const all = click.files.land(file, before, after);
        // An explicit undo/redo in a composed action starts another history
        // step, while the host still lands one delta for the entire click.
        const earlier = pending
          .get(sessionId)
          ?.get(identity({ ...target, prepared: all }));
        const start =
          earlier?.kind === "layer" ? earlier.prepared.before : before;
        note(sessionId, {
          ...target,
          prepared: all.before === start ? all : preparedFile(start, after),
        });
      },
      undo: (sessionId) => {
        step();
        return this.undo(click, sessionId);
      },
      redo: (sessionId) => {
        step();
        return this.redo(click, sessionId);
      },
      commit: () => {
        step();
        const moved = new Map(working);
        working.clear();
        const landed = held.flush();
        for (const [sessionId, history] of moved) {
          const materialize = (step: Step) =>
            step.map((c) => (c.kind === "layer" ? current(c) : c));
          this.put(
            sessionId,
            revised.size
              ? {
                  past: history.past.map(materialize),
                  future: history.future.map(materialize),
                }
              : history,
          );
        }
        return landed;
      },
    };
  }

  private undo(click: Click, sessionId: SessionId): Step {
    const history = click.historyOf(sessionId);
    const step = history.past.at(-1);
    if (step === undefined) {
      throw new BadVerbArgs("undo: nothing to undo");
    }
    this.apply(
      click,
      sessionId,
      step,
      "before",
      "undo",
      afterUndo(history, step),
    );
    return step;
  }

  private redo(click: Click, sessionId: SessionId): Step {
    const history = click.historyOf(sessionId);
    const { past, future } = history;
    const step = future.at(-1);
    if (step === undefined) {
      throw new BadVerbArgs("redo: nothing to redo");
    }
    this.apply(click, sessionId, step, "after", "redo", {
      past: [...past, step],
      future: future.slice(0, -1),
    });
    return step;
  }

  // [LAW:no-silent-failure] A step is refused whole when a target it steps
  // has moved, a session pick or a setting of a file: what moved is named,
  // and the target's now-unreachable changes leave both stacks (see the
  // header). Otherwise each pick is written through the click, and each file
  // is written as the step's changes, or their inverse, applied over the
  // file as the click reads it, so a write to another setting of the
  // file never stops it. [LAW:single-enforcer] That text has not been loaded
  // by anyone, so it passes the gate every click's write passes before it
  // lands.
  private apply(
    click: Click,
    sessionId: SessionId,
    step: Step,
    to: "before" | "after",
    verb: "undo" | "redo",
    then: SessionHistory,
  ): void {
    const stepped = step.map((c) => stepOf(click, sessionId, c, to));
    const stale = stepped.flatMap((s) => (s.kind === "moved" ? [s] : []));
    if (stale.length > 0) {
      this.put(
        sessionId,
        forgotten(this.history(sessionId), new Set(stale.map((s) => s.target))),
      );
      throw new BadVerbArgs(
        `${verb}: ${stale.map((s) => s.what).join(", ")} changed since that edit. The operation was rejected to avoid overwriting the change; the entry was removed from this session's undo history.`,
      );
    }
    const files = stepped.flatMap((s) => (s.kind === "file" ? [s] : []));
    // Each file is proved between the others as the step leaves them: a step
    // that wrote two layers is only ever loaded whole.
    const stepTexts = new Map(files.map(({ file, text }) => [file, text]));
    const read = (file: string): LayerContent => {
      const text = stepTexts.get(file);
      return text === undefined ? click.files.read(file) : contentOfText(text);
    };
    for (const { file, text } of files) click.files.prove(file, text, read);
    for (const { change, ...s } of files) {
      const before = requireLayerText(s.file, click.files.read(s.file));
      const all = click.files.land(s.file, before, s.text);
      const delta = before === all.before ? all : preparedFile(before, s.text);
      click.revised.set(change, () => ({
        ...change,
        changes: TOWARD[to](delta.changes()),
      }));
    }
    for (const s of stepped)
      if (s.kind === "session")
        if (s.value === null) click.held.clear(sessionId, s.key);
        else click.held.set(sessionId, s.key, s.value);
    click.move(sessionId, then);
  }

  // The host let go of the session (see `SessionState.release`): nothing is
  // held or written back of it.
  release(sessionId: SessionId): void {
    this.moved.forget(sessionId);
    runInAction(() => this.held.delete(sessionId));
  }

  private put(sessionId: SessionId, history: SessionHistory): void {
    this.hold(sessionId, history);
    this.moved.put(sessionId);
  }

  // [LAW:single-enforcer] The one setter of what is held of a session: its
  // history within its bound, and a history holding nothing not held at all.
  private hold(sessionId: SessionId, history: SessionHistory): SessionHistory {
    const kept = bounded(history);
    runInAction(() => {
      if (holdsNothing(kept)) this.held.delete(sessionId);
      else this.held.set(sessionId, kept);
    });
    return kept;
  }
}

// [LAW:single-enforcer] A session's history within its bound: at most
// MAX_STEPS each way, its oldest dropped. The same history when it is.
function bounded(history: SessionHistory): SessionHistory {
  const { past, future } = history;
  return past.length <= MAX_STEPS && future.length <= MAX_STEPS
    ? history
    : { past: past.slice(-MAX_STEPS), future: future.slice(-MAX_STEPS) };
}

function afterUndo(history: SessionHistory, step: Step): SessionHistory {
  return {
    past: history.past.slice(0, -1),
    future: [...history.future, step],
  };
}

function without(steps: readonly Step[], gone: ReadonlySet<string>): Step[] {
  return steps
    .map((step) => step.filter((c) => !gone.has(identity(c))))
    .filter((step) => step.length > 0);
}

export function describeStep(step: Step): string {
  return step.map((c) => targetOf(c).what).join(", ");
}

// ─── A click ─────────────────────────────────────────────────────────────────

// What a click steps its history through: the session writes it holds, the
// files its changes go to, and each session's history as the click leaves it.
interface Click {
  readonly revised: Map<LayerChange, () => LayerChange>;
  readonly current: (change: LayerChange) => LayerChange;
  readonly held: SessionStateRW;
  readonly files: ConfigFiles;
  readonly historyOf: (sessionId: SessionId) => SessionHistory;
  readonly move: (sessionId: SessionId, history: SessionHistory) => void;
}

// [LAW:dataflow-not-control-flow] A layer's changes stepped each way: redo
// makes them again, undo makes their inverse.
const TOWARD: Readonly<
  Record<
    "before" | "after",
    (changes: readonly ConfigChange[]) => readonly ConfigChange[]
  >
> = { before: invertChanges, after: (changes) => changes };

// What a change stepped to `to` writes, read in the click: a session pick's
// value, or the file's text with the step's changes stepped toward `to`
// applied over it; or, when the pick or a setting of the file no longer holds
// what the step stepped from, what moved.
type Stepped =
  | {
      readonly kind: "session";
      readonly key: string;
      readonly value: string | null;
    }
  | {
      readonly kind: "file";
      readonly change: LayerChange;
      readonly file: string;
      readonly text: string | null;
    }
  | { readonly kind: "moved"; readonly target: string; readonly what: string };

function stepOf(
  click: Click,
  sessionId: SessionId,
  change: Change,
  to: "before" | "after",
): Stepped {
  const from = to === "before" ? "after" : "before";
  if (change.kind === "session")
    return click.held.get(sessionId, change.key) === change[from]
      ? { kind: "session", key: change.key, value: change[to] }
      : {
          kind: "moved",
          target: identity(change),
          what: targetOf(change).what,
        };
  const live = click.current(change);
  // [LAW:no-silent-failure] A role the chain no longer holds, or one that now
  // resolves to another file, is a target that moved: the file the step was
  // made on is no file this click may write.
  const file = click.files.pathOf(live.role);
  if (file === null || digestOf(file) !== live.digest)
    return {
      kind: "moved",
      target: identity(live),
      what: `${targetOf(live).what} (${file === null ? "this session renders from none now" : "it is another file now"})`,
    };
  const applied = applyChanges(
    requireLayerText(file, click.files.read(file)),
    TOWARD[to](live.changes),
    undefined,
    true,
  );
  return applied.kind === "applied"
    ? { kind: "file", change, file, text: applied.text }
    : {
        kind: "moved",
        target: identity(live),
        what:
          applied.kind === "incomplete"
            ? `${file}: ${applied.reason}`
            : `${addressText(applied.at)} in the ${live.role} layer`,
      };
}

// The history with every change to the targets gone from both stacks.
function forgotten(
  { past, future }: SessionHistory,
  gone: ReadonlySet<string>,
): SessionHistory {
  return { past: without(past, gone), future: without(future, gone) };
}

// [LAW:no-ambient-temporal-coupling] A click's session writes, held over the
// store until its consequence lands (`flush`): nothing outside the click sees
// a write whose click may not land, and the click reads its own.
function heldWrites(store: SessionStateRW): SessionStateRW & {
  readonly writes: Journal["writes"];
  readonly flush: () => ClickWrites;
} {
  const held = new Map<SessionId, Map<string, string | null>>();
  const put = (sessionId: SessionId, key: string, value: string | null) => {
    const writes = held.get(sessionId) ?? new Map<string, string | null>();
    writes.set(key, value);
    held.set(sessionId, writes);
  };
  const writes = (sessionId: SessionId): ReadonlyMap<string, string | null> =>
    held.get(sessionId) ?? new Map();
  const get = (sessionId: SessionId, key: string): string | null => {
    const own = writes(sessionId);
    return own.has(key) ? own.get(key)! : store.get(sessionId, key);
  };
  return {
    get,
    revision: (sessionId) => store.revision(sessionId),
    writes,
    set: (sessionId, key, value) => put(sessionId, key, value),
    setBatch: (sessionId, pairs) => {
      for (const { key, value } of pairs) put(sessionId, key, value);
    },
    clear: (sessionId, key) => put(sessionId, key, null),
    picked: (sessionId) =>
      pickedThrough(store.picked(sessionId), writes(sessionId).keys(), (key) =>
        get(sessionId, key),
      ),
    // One transaction, so no observer sees half a click.
    flush: () => {
      const landed = new Map(held);
      runInAction(() => {
        for (const [sessionId, writes] of held) {
          const sets = [...writes].flatMap(([key, value]) =>
            value === null ? [] : [{ key, value }],
          );
          if (sets.length > 0) store.setBatch(sessionId, sets);
          for (const [key, value] of writes)
            if (value === null) store.clear(sessionId, key);
        }
        held.clear();
      });
      return landed;
    },
  };
}
