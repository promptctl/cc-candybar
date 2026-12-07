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
import { evictedPast, putNewest, toNewest } from "../utils/recency";
import { StoredMoves } from "./stored-moves";
import {
  withoutRetiredKeys,
  type SessionPicks,
} from "../renderer-interface/stored-state";
import {
  NO_SESSION_CONFIG,
  readSessionConfig,
  sessionConfigWith,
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
// [LAW:one-source-of-truth] `values` holds every pick, a setting's too, so
// one read answers for both. `config` is the session's config layer as the
// host last held it: the settings among the picks are written into it, and
// what it is handed back as replaces them.
interface Session {
  readonly values: Map<string, string>;
  revision: number;
  config: SessionConfig;
}

// [LAW:one-source-of-truth] A config layer's settings laid over a session's
// picks: the layer is the store of every setting it can hold, so one it does
// not hold is not picked. A layer that cannot be read decides nothing.
function underConfig(
  values: Map<string, string>,
  config: SessionConfig,
): boolean {
  if (!config.editable) return false;
  let moved = false;
  for (const key of settingPicksOf(values).keys())
    if (!config.picks.has(key)) moved = values.delete(key) || moved;
  for (const [key, pick] of config.picks)
    if (values.get(key) !== pick) {
      values.set(key, pick);
      moved = true;
    }
  return moved;
}

// Generous headroom over realistic concurrent-session counts; matches the
// render cache's LRU bound. Only a session no click has written to for longest
// is ever evicted — eviction *is* "drop dead sessions".
const DEFAULT_MAX_SESSIONS = 256;

export class SessionState implements SessionStateReader, SessionStateRW {
  // [LAW:types-are-the-program] Insertion order is recency order, the order
  // each session was last written or heard by a request: the store cannot
  // hold more than maxSessions, so the bound is structural, not dependent on
  // an external prune caller, and drops the session idle longest. A read
  // moves nothing, so the host's copy, told of every move, keeps the order.
  private readonly sessions: Map<SessionId, Session>;
  private readonly moved = new StoredMoves();
  // The config layers rewritten since the host was last told.
  private rewritten: StoreWrite[] = [];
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
        const values = new Map(
          Object.entries((loaded as Record<string, SessionPicks>)[id] ?? {}),
        );
        const text = texts[id];
        const config = readSessionConfig(text ?? null);
        // A layer with a file is the store of the settings. With none, the
        // settings among the picks are ones a file has yet to be written
        // for, which the first drain does.
        if (text !== undefined) underConfig(values, config);
        if (settingPicksOf(values).size !== config.picks.size)
          this.moved.put(id);
        return [id, { values, revision: ++this.head, config }];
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
    return this.sessions.get(sessionId)?.values.get(key) ?? null;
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
  // changes nothing, and moves no session in the recency order.
  setBatch(
    sessionId: SessionId,
    pairs: ReadonlyArray<{ key: string; value: string }>,
  ): void {
    const held = this.sessions.get(sessionId);
    if (!pairs.some(({ key, value }) => held?.values.get(key) !== value))
      return;
    runInAction(() => {
      const session = held ?? {
        values: new Map<string, string>(),
        revision: 0,
        config: NO_SESSION_CONFIG,
      };
      for (const { key, value } of pairs) session.values.set(key, value);
      this.changed(sessionId, session);
      this.evictOldest();
      this.atom.reportChanged();
    });
  }

  clear(sessionId: SessionId, key: string): void {
    const session = this.sessions.get(sessionId);
    if (session === undefined || !session.values.has(key)) return;
    runInAction(() => {
      session.values.delete(key);
      // An emptied session is a non-state — drop it so it neither occupies a
      // cap slot nor persists as a `{ "sid": {} }` husk. [LAW:one-source-of-truth]
      // One whose config layer still has a file holds that.
      if (session.values.size === 0 && session.config.text === null)
        this.dropped(sessionId);
      else this.changed(sessionId, session);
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
  // settings replace the session's, and every reader is told.
  configured(sessionId: SessionId, text: string | null): void {
    const held = this.sessions.get(sessionId);
    if ((held?.config.text ?? null) === text) return;
    runInAction(() => {
      const session = held ?? {
        values: new Map<string, string>(),
        revision: 0,
        config: NO_SESSION_CONFIG,
      };
      session.config = readSessionConfig(text);
      underConfig(session.values, session.config);
      if (session.values.size === 0 && text === null) this.dropped(sessionId);
      else this.changed(sessionId, session);
      this.evictOldest();
      this.atom.reportChanged();
    });
  }

  // [LAW:one-source-of-truth] A session that continues another starts from a
  // copy of what is stored for it: its settings and what else outlives a
  // renderer. One that already holds something is not new, and keeps its own.
  // The copy is a write like any other, so it reaches the session's own files.
  continued(from: SessionId, to: SessionId): void {
    const source = this.sessions.get(from);
    if (source === undefined || this.sessions.has(to)) return;
    const outlives = withoutRetiredKeys(Object.fromEntries(source.values));
    if (outlives.kind !== "ok") return;
    this.setBatch(
      to,
      Object.entries(outlives.value.value).map(([key, value]) => ({
        key,
        value,
      })),
    );
  }

  // [LAW:no-silent-failure] What of a session's config layer this build does
  // not read, for its bar to say.
  configProblems(sessionId: SessionId): readonly string[] {
    this.atom.reportObserved();
    return this.sessions.get(sessionId)?.config.problems ?? [];
  }

  // What the host has not yet been told: each session that moved, as it now
  // stands (null for one dropped) or only its place, in the order they last
  // moved. A session's settings go to its config layer first, so what is told
  // of its other state leaves them out.
  drain(): StoreWrite[] {
    return this.moved.drain((key, moved): StoreWrite => {
      if (moved === "heard")
        return { kind: "heard", store: "session-state", key };
      this.rewrite(key);
      return {
        kind: "put",
        store: "session-state",
        key,
        value: this.valuesOf(key),
      };
    });
  }

  // The config layers rewritten by the drains since the last one of these.
  drainConfigs(): StoreWrite[] {
    const rewritten = this.rewritten;
    this.rewritten = [];
    return rewritten;
  }

  // [LAW:one-source-of-truth] The session's config layer brought to the
  // settings it picks. The layer held here becomes what was written, so the
  // next change is written from it; the host says so if the file disagreed.
  private rewrite(sessionId: SessionId): void {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return;
    const was = session.config.text;
    const text = sessionConfigWith(
      session.config,
      settingPicksOf(session.values),
    );
    if (text === was) return;
    session.config = readSessionConfig(text);
    // A session left holding nothing, its layer's file gone, is no state.
    if (session.values.size === 0 && text === null)
      this.sessions.delete(sessionId);
    this.rewritten.push({
      kind: "put",
      store: "session-config",
      key: sessionId,
      value: text,
      was,
    });
  }

  // [LAW:single-enforcer] What the host keeps of a session is what a load of
  // its file keeps, so the file never holds a pick only this renderer reads
  // (edit mode's own), and a load that drops one is reading an older build's.
  private valuesOf(sessionId: SessionId): SessionPicks | null {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return null;
    // What the config layer holds is kept there, and nowhere else.
    const others = [...session.values].filter(
      ([key]) => !session.config.picks.has(key),
    );
    if (others.length === 0) return null;
    const outlives = withoutRetiredKeys(Object.fromEntries(others));
    return outlives.kind === "ok" ? outlives.value.value : null;
  }

  // Move-to-end: re-inserting at the tail makes this the most recently
  // written, here and in what the host is told.
  private changed(sessionId: SessionId, session: Session): void {
    session.revision = ++this.head;
    putNewest(this.sessions, sessionId, session);
    this.told(sessionId);
  }

  private dropped(sessionId: SessionId): void {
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
    for (const id of evictedPast(this.sessions, this.maxSessions))
      this.dropped(id);
  }
}
