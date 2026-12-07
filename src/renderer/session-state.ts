// [LAW:one-type-per-behavior] One generic store for all per-session state.
// Adding a new per-session value is just picking a string key — no new class,
// no DI wiring, no cache invalidation.
//
// [LAW:single-enforcer] Reads are MobX-tracked through a single internal atom.
// Every get() reports observed; every set/clear/prune reports changed. A DSL
// computed that reads SessionState via this object will re-evaluate whenever
// any (sessionId, key) pair mutates — coarse-grained on purpose, since
// session-state mutations are rare (clicks) and computeds are cheap. The
// alternative — per-key atoms — would be lower-cardinality reactivity at the
// cost of a much wider API surface; we don't need it.
//
// Outside a reactive context (the common case: ad-hoc gets from the segments
// renderer), atom.reportObserved is a no-op. Tests that construct SessionState
// without any observer see no change in behavior.

import { createAtom, type IAtom, runInAction } from "mobx";
import type { SessionId } from "../daemon/foundations/session-id";
import type { RendererStats } from "../renderer-interface/renderer-stats";
import type {
  SessionStateReader,
  SessionStateRW,
} from "../renderer-interface/session-state";
import type {
  StoredState,
  StoreWrite,
} from "../renderer-interface/stored-state";
import { putNewest, toNewest } from "../utils/recency";
import { StoredMoves } from "./stored-moves";
import {
  withoutRetiredKeys,
  type SessionPicks,
} from "../renderer-interface/stored-state";
import {
  NO_SESSION_CONFIG,
  picksOf,
  problemsOf,
  readSessionConfig,
  refusalOf,
  refusedPick,
  sessionConfigWith,
  settingFieldOf,
  settingPicksOf,
  type SessionConfig,
} from "../config/session-config";

// [LAW:one-source-of-truth] A view of `store` that reports, once a write has
// landed, each key it touched that `records` admits — its value before the
// write and what the store then reads — so a write that throws reports
// nothing. Both click histories (settings and navigation) journal through it,
// differing only in the keys they keep and what they fold a change into.
export function recordingView(
  store: SessionStateRW,
  records: (key: string) => boolean,
  onChange: (
    sessionId: SessionId,
    key: string,
    before: string | null,
    after: string | null,
  ) => void,
): SessionStateRW {
  const recorded = (
    sessionId: SessionId,
    keys: readonly string[],
    write: () => void,
  ): void => {
    const before = keys
      .filter(records)
      .map((key) => ({ key, before: store.get(sessionId, key) }));
    write();
    for (const { key, before: b } of before) {
      onChange(sessionId, key, b, store.get(sessionId, key));
    }
  };
  return {
    get: (sessionId, key) => store.get(sessionId, key),
    revision: (sessionId) => store.revision(sessionId),
    set: (sessionId, key, value) =>
      recorded(sessionId, [key], () => store.set(sessionId, key, value)),
    setBatch: (sessionId, pairs) =>
      recorded(
        sessionId,
        pairs.map((p) => p.key),
        () => store.setBatch(sessionId, pairs),
      ),
    clear: (sessionId, key) =>
      recorded(sessionId, [key], () => store.clear(sessionId, key)),
  };
}

// One session's state, and the store's revision when it last changed.
// [LAW:one-source-of-truth] The revision lives on the entry it describes, so a
// session the store drops takes its revision with it.
// [LAW:one-source-of-truth] A setting the session picks is held in `config`,
// its config layer, and nowhere else: a read of a setting's key reads the
// layer, and a write of one rewrites it. `values` holds every other pick.
interface Session {
  readonly values: Map<string, string>;
  revision: number;
  config: SessionConfig;
  // [LAW:no-silent-failure] Each setting kept for the session before
  // settings had a layer, whose pick a layer has no place for: it is dropped,
  // and the session's bar says which while this renderer lives.
  readonly lost: readonly string[];
}

// A session nothing is held of yet.
const fresh = (): Session => ({
  values: new Map<string, string>(),
  revision: 0,
  config: NO_SESSION_CONFIG,
  lost: [],
});

const isSetting = (key: string): boolean => settingFieldOf(key) !== undefined;

const pickOf = (session: Session | undefined, key: string): string | null =>
  (isSetting(key)
    ? picksOf(session?.config ?? NO_SESSION_CONFIG).get(key)
    : session?.values.get(key)) ?? null;

// Generous headroom over realistic concurrent-session counts; matches the
// render cache's LRU bound. Only a session no click has written to for longest
// is ever evicted — eviction *is* "drop dead sessions".
const DEFAULT_MAX_SESSIONS = 256;

// [LAW:types-are-the-program] What became of naming the session a new one
// continues: its state copied, or why nothing was.
export type Continued =
  | "copied"
  | "nothing-to-copy"
  | "source-not-held"
  | "not-new";

// What a store holds per session, as a continuation reads and copies it.
interface Continuable {
  holds(session: SessionId): boolean;
  copy(from: SessionId, to: SessionId): boolean;
}

// [LAW:single-enforcer] A session that continues another starts from a copy
// of what every store holds for it, and the two part from there. Whether the
// session is new is decided once, over every store: one that holds anything
// of it in any is not, and keeps its own.
// [LAW:nothing-unseen] Answers what it did, for the turn's record.
export const continuation =
  (stores: readonly Continuable[]) =>
  (from: SessionId, to: SessionId): Continued => {
    if (stores.some((store) => store.holds(to))) return "not-new";
    if (!stores.some((store) => store.holds(from))) return "source-not-held";
    return stores.map((store) => store.copy(from, to)).some(Boolean)
      ? "copied"
      : "nothing-to-copy";
  };

// A config layer's write the host is owed: the text the layer is now, and
// the text the host last held, which it lands the difference from.
interface Rewritten {
  readonly was: string | null;
  readonly value: string | null;
}

export class SessionState implements SessionStateReader, SessionStateRW {
  // [LAW:types-are-the-program] Insertion order is recency order, the order
  // each session was last written or heard by a request: the store cannot
  // hold more than maxSessions, so the bound is structural, not dependent on
  // an external prune caller, and drops the session idle longest. A read
  // moves nothing, so the host's copy, told of every move, keeps the order.
  private readonly sessions: Map<SessionId, Session>;
  private readonly moved = new StoredMoves();
  // [LAW:one-source-of-truth] The config layers rewritten since the host was
  // last told, each from the text the host holds to the text it is now.
  private readonly rewritten = new Map<SessionId, Rewritten>();
  // [LAW:single-enforcer] The store's revision: counts every change any
  // writer makes, so it never repeats while the store lives.
  private head = 0;
  // [LAW:single-enforcer] One atom; every read reports observed against it,
  // every mutation reports changed. Coarse-grained reactivity is correct for
  // session-state's load — mutations are rare and computeds are cheap.
  private readonly atom: IAtom = createAtom("SessionState");

  // `loaded` is what the profile holds, oldest first, as the host handed it
  // in, and `configs` each session's config layer.
  constructor(
    loaded: StoredState["sessions"] = {},
    private readonly maxSessions: number = DEFAULT_MAX_SESSIONS,
    configs: StoredState["configs"] = {},
  ) {
    const texts = configs as Readonly<Record<string, string>>;
    const ids = new Set([
      ...(Object.keys(loaded) as SessionId[]),
      ...(Object.keys(texts) as SessionId[]),
    ]);
    this.sessions = new Map(
      [...ids].map((id): [SessionId, Session] => {
        const picks = Object.entries(
          (loaded as Record<string, SessionPicks>)[id] ?? {},
        );
        const session: Session = {
          values: new Map(picks.filter(([key]) => !isSetting(key))),
          revision: ++this.head,
          config: readSessionConfig(texts[id] ?? null),
          lost: picks.flatMap(([key, pick]) => {
            const refused = refusedPick(key, pick);
            return refused === null ? [] : [`${refused}, so it is dropped`];
          }),
        };
        // [LAW:one-source-of-truth] Picks kept before settings had a layer
        // hold them. With no layer yet they are written into one; a layer
        // with a file is the store already. Either way the picks' file is
        // told, so it stops holding a setting.
        const settings = picks.filter(([key]) => isSetting(key));
        if (settings.length > 0) this.moved.put(id);
        if (texts[id] === undefined)
          this.layered(
            id,
            session,
            sessionConfigWith(session.config, settingPicksOf(settings)),
          );
        return [id, session];
      }),
    );
    // A profile over the bound loses its oldest at once, and the host hears
    // it with the first turn's writes.
    this.evictOldest();
  }

  get(sessionId: SessionId, key: string): string | null {
    // [LAW:single-enforcer] reportObserved is the reactive-dep registration —
    // outside a tracking context (the common direct-read case) it is a no-op.
    this.atom.reportObserved();
    return pickOf(this.sessions.get(sessionId), key);
  }

  revision(sessionId: SessionId): number {
    this.atom.reportObserved();
    return this.sessions.get(sessionId)?.revision ?? 0;
  }

  // How many derivations are subscribed to this store right now — every
  // computed that read session state and has not been released. Live configs
  // keep a bounded number; a count that climbs while the render cache does not
  // is a disposed store still held, which nothing else would show short of a
  // heap snapshot. [LAW:nothing-unseen]
  // The atom's own observer set (`IDepTreeNode.observers_`, the field MobX's
  // dependency-tree API reads), `null` once nothing observes it. The other
  // public view, `getObserverTree`, materialises the whole recursive tree —
  // one node per observer per path — to answer this direct count, on the
  // daemon's request thread.
  observers(): number {
    return this.atom.observers_?.size ?? 0;
  }

  // The store's revision: how many changes any writer has made to it.
  latestRevision(): number {
    return this.head;
  }

  // How many sessions the store holds.
  size(): number {
    return this.sessions.size;
  }

  stats(): RendererStats["sessionState"] {
    return {
      sessions: this.size(),
      observers: this.observers(),
      revision: this.latestRevision(),
    };
  }

  // [LAW:one-source-of-truth] set is the degenerate single-pair form of
  // setBatch — one write path through the store.
  set(sessionId: SessionId, key: string, value: string): void {
    this.setBatch(sessionId, [{ key, value }]);
  }

  // [LAW:no-silent-failure] Atomic commit of N pairs: every write lands
  // BEFORE the single reportChanged() that marks the transaction complete, so
  // no observer sees half of it. A batch that writes only values already held
  // changes nothing, and moves no session in the recency order. A setting
  // its layer has no place for throws before anything is written: the click
  // that made it says why, and nothing holds a setting no file does.
  setBatch(
    sessionId: SessionId,
    pairs: ReadonlyArray<{ key: string; value: string }>,
  ): void {
    const held = this.sessions.get(sessionId);
    if (!pairs.some(({ key, value }) => pickOf(held, key) !== value)) return;
    const session = held ?? fresh();
    const layer = this.layerWith(
      session,
      pairs.filter(({ key }) => isSetting(key)),
    );
    runInAction(() => {
      for (const { key, value } of pairs)
        if (!isSetting(key)) session.values.set(key, value);
      this.layered(sessionId, session, layer);
      this.settled(sessionId, session);
      this.evictOldest();
      this.atom.reportChanged();
    });
  }

  clear(sessionId: SessionId, key: string): void {
    const session = this.sessions.get(sessionId);
    if (session === undefined || pickOf(session, key) === null) return;
    runInAction(() => {
      session.values.delete(key);
      const settings = new Map(picksOf(session.config));
      settings.delete(key);
      this.layered(
        sessionId,
        session,
        sessionConfigWith(session.config, settingPicksOf(settings)),
      );
      this.settled(sessionId, session);
      this.atom.reportChanged();
    });
  }

  // A request from the session: it moves to the newest end, so the bound
  // drops the session idle longest. What it holds is unchanged, so no reader
  // is told, and the host hears only its place.
  heard(sessionId: SessionId): void {
    if (toNewest(this.sessions, sessionId)) this.moved.heard(sessionId);
  }

  // [LAW:single-enforcer] The host's word on a session's config layer: its
  // file as it now stands, read where the settings are (a hand edit, another
  // program's write, or the host's own merge of a write of ours). Its
  // settings are the session's, and every reader is told.
  configured(sessionId: SessionId, text: string | null): void {
    const held = this.sessions.get(sessionId);
    if ((held?.config.text ?? null) === text) return;
    runInAction(() => {
      const session = held ?? fresh();
      session.config = readSessionConfig(text);
      this.settled(sessionId, session);
      this.evictOldest();
      this.atom.reportChanged();
    });
  }

  holds(sessionId: SessionId): boolean {
    return this.sessions.has(sessionId);
  }

  // A session that continues another starts from a copy of what is stored
  // for it (see `continuation`): its settings and what else outlives a
  // renderer. The copy is a write like any other, so it reaches the
  // session's own files. Whether anything was copied.
  copy(from: SessionId, to: SessionId): boolean {
    const source = this.sessions.get(from);
    if (source === undefined) return false;
    const outlives = withoutRetiredKeys(Object.fromEntries(source.values));
    const copied = [
      ...Object.entries(outlives.kind === "ok" ? outlives.value.value : {}),
      ...picksOf(source.config),
    ].map(([key, value]) => ({ key, value }));
    this.setBatch(to, copied);
    return copied.length > 0;
  }

  // [LAW:one-source-of-truth] The host removed everything it kept of the
  // session, so nothing is held of it here either.
  removed(sessionId: SessionId): void {
    if (!this.sessions.has(sessionId)) return;
    runInAction(() => {
      this.dropped(sessionId);
      this.atom.reportChanged();
    });
  }

  // [LAW:no-silent-failure] What of a session's config layer this build does
  // not read, for its bar to say.
  configProblems(sessionId: SessionId): readonly string[] {
    this.atom.reportObserved();
    const session = this.sessions.get(sessionId);
    return [
      ...problemsOf(session?.config ?? NO_SESSION_CONFIG),
      ...(session?.lost ?? []),
    ];
  }

  // What the host has not yet been told: each session that moved, as it now
  // stands (null for one dropped) or only its place, in the order they last
  // moved. A session's settings are its config layer's, told beside these.
  drain(): StoreWrite[] {
    return this.moved.drain(
      (key, moved): StoreWrite =>
        moved === "heard"
          ? { kind: "heard", store: "session-state", key }
          : {
              kind: "put",
              store: "session-state",
              key,
              value: this.valuesOf(key),
            },
    );
  }

  // The config layers rewritten since the last one of these.
  drainConfigs(): StoreWrite[] {
    const writes = [...this.rewritten].flatMap(
      ([key, { was, value }]): StoreWrite[] =>
        value === was
          ? []
          : [{ kind: "put", store: "session-config", key, value, was }],
    );
    this.rewritten.clear();
    return writes;
  }

  // [LAW:single-enforcer] The text of the session's layer once it holds
  // `settings` over the ones it has, or a throw that says why it cannot: the
  // layer did not read, or a pick is no value of its setting.
  private layerWith(
    session: Session,
    settings: ReadonlyArray<{ key: string; value: string }>,
  ): string | null {
    if (settings.length === 0) return session.config.text;
    const refusal = refusalOf(session.config);
    if (refusal !== null)
      throw new Error(
        `this session's config cannot take a setting until it reads: ${refusal}`,
      );
    const picks = settingPicksOf([
      ...picksOf(session.config),
      ...settings.map(({ key, value }): [string, string] => [key, value]),
    ]);
    for (const { key, value } of settings) {
      const refused = refusedPick(key, value);
      if (refused !== null) throw new Error(refused);
    }
    return sessionConfigWith(session.config, picks);
  }

  // The session's layer is `text` from here, and the host is owed it.
  private layered(
    sessionId: SessionId,
    session: Session,
    text: string | null,
  ): void {
    if (text === session.config.text) return;
    this.owed(sessionId, session.config.text, text);
    session.config = readSessionConfig(text);
  }

  // [LAW:single-enforcer] Every change of a session ends here: one left
  // holding nothing, with no layer, is no state, so it neither takes a slot
  // of the bound nor persists as an empty entry.
  private settled(sessionId: SessionId, session: Session): void {
    if (session.values.size === 0 && session.config.text === null)
      this.dropped(sessionId);
    else this.changed(sessionId, session);
  }

  // The host is owed the layer as it now is, from the text it last held.
  private owed(
    sessionId: SessionId,
    was: string | null,
    value: string | null,
  ): void {
    this.rewritten.set(sessionId, {
      was: this.rewritten.has(sessionId)
        ? this.rewritten.get(sessionId)!.was
        : was,
      value,
    });
  }

  // [LAW:single-enforcer] What the host keeps of a session is what a load of
  // its file keeps, so the file never holds a pick only this renderer reads
  // (edit mode's own), and a load that drops one is reading an older build's.
  private valuesOf(sessionId: SessionId): SessionPicks | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined || session.values.size === 0) return null;
    const outlives = withoutRetiredKeys(Object.fromEntries(session.values));
    return outlives.kind === "ok" ? outlives.value.value : null;
  }

  // Move-to-end: re-inserting at the tail makes this the most recently
  // written, here and in what the host is told.
  private changed(sessionId: SessionId, session: Session): void {
    session.revision = ++this.head;
    putNewest(this.sessions, sessionId, session);
    this.told(sessionId);
  }

  // A session no longer held: its layer goes with it, so no file keeps
  // settings for a session this store holds nothing of.
  private dropped(sessionId: SessionId): void {
    const text = this.sessions.get(sessionId)?.config.text ?? null;
    if (text !== null) this.owed(sessionId, text, null);
    this.head++;
    putNewest(this.sessions, sessionId, null);
    this.told(sessionId);
  }

  private told(sessionId: SessionId): void {
    this.moved.put(sessionId);
  }

  // Each session the bound forgets is dropped as a write would drop it, here
  // and in what the host is told.
  private evictOldest(): void {
    const over = this.sessions.size - this.maxSessions;
    for (const id of [...this.sessions.keys()].slice(0, Math.max(0, over)))
      this.dropped(id);
  }
}
