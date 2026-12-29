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

import { SETTINGS_NS } from "../config/reserved-names.js";
import { isHarmonySetting } from "../renderer-interface/settings-schema.js";
import { GLOBAL_FIELDS } from "../config/globals-fields.js";
import { isSettingKey as isSetting } from "../config/session-key.js";
import { createAtom, type IAtom, runInAction } from "mobx";
import type { SessionId } from "../daemon/foundations/session-id";
import type { RendererStats } from "../renderer-interface/renderer-stats";
import type {
  SessionStateReader,
  SessionStateRW,
} from "../renderer-interface/session-state";
import type { StoreWrite } from "../renderer-interface/stored-state";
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
  refusedPick,
  sessionConfigTaking,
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
    picked: (sessionId) => store.picked(sessionId),
  };
}

// [LAW:one-source-of-truth] The settings a session picks, read through a view
// that holds writes of its own: every setting it is laid on or has written
// that its own read still finds. The view's `get` is the one overlay rule, so
// what it reads and what it says is picked cannot disagree.
export function pickedThrough(
  under: ReadonlySet<string>,
  written: Iterable<string>,
  read: (key: string) => string | null,
): ReadonlySet<string> {
  return new Set(
    [...under, ...written].filter(
      (key) => isSetting(key) && read(key) !== null,
    ),
  );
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
  // [LAW:no-silent-failure] What this handoff retained or dropped during migration.
  readonly lost: readonly string[];
}

// [LAW:no-ambient-temporal-coupling] Keep conflicting historical values
// recoverable under a reserved key. Clearing the newer pick must never
// re-adopt the old one. Only a validated integer occurs in this suffix.
const LEGACY_CONFLICT = SETTINGS_NS + "legacyPick.";

const pickOf = (session: Session | undefined, key: string): string | null =>
  (isSetting(key)
    ? picksOf(session?.config ?? NO_SESSION_CONFIG).get(key)
    : session?.values.get(key)) ?? null;

// A config layer's write the host is owed: the text the layer is now, and
// the text the host last held, which it lands the difference from.
interface Rewritten {
  readonly was: string | null;
  readonly value: string | null;
}

export class SessionState implements SessionStateReader, SessionStateRW {
  // [LAW:one-source-of-truth] The host decides which sessions there are and
  // which this renderer serves: one is held here from when the host hands it
  // in until the host lets go of it, holding nothing or not. Nothing here
  // drops a session for being many, since that would be a second answer to
  // whether a session exists, and would take its settings' file with it.
  private readonly sessions = new Map<SessionId, Session>();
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

  // [LAW:one-source-of-truth] A session the host hands in: its picks and its
  // config layer as their files stand, which replace whatever was held of
  // it, since its files are the authority.
  take(
    sessionId: SessionId,
    picks: SessionPicks | null,
    text: string | null,
  ): void {
    const entries = Object.entries(picks ?? {});
    const config = readSessionConfig(text);
    // [LAW:one-source-of-truth] Formerly author-owned keys may hold anything.
    // Keep the original bytes until the host hands back a matching, valid pick.
    const values = new Map<string, string>();
    const settings: Array<[string, string]> = [];
    const lost: string[] = [];
    for (const [key, raw] of entries) {
      if (isHarmonySetting(key)) {
        const valid = GLOBAL_FIELDS[key].parse(raw) !== null;
        const landed = picksOf(config).get(key);
        if (valid && landed === raw) continue;
        if (valid && landed !== undefined) {
          values.set(`${LEGACY_CONFLICT}${key}.${raw}`, raw);
          continue;
        }
        const why = valid
          ? "its session config did not adopt that value"
          : "outside its harmony setting domain";
        lost.push(`legacy ${key} kept in session-state: ${why}`);
      } else if (isSetting(key)) {
        settings.push([key, raw]);
        const refused = refusedPick(key, raw);
        if (refused !== null) lost.push(`${refused}, so it is dropped`);
        continue;
      }
      values.set(key, raw);
    }
    for (const key of values.keys()) {
      if (key.startsWith(LEGACY_CONFLICT))
        lost.push(
          `legacy ${key.slice(LEGACY_CONFLICT.length).split(".")[0]} conflicted with session config; recover the original from session-state key ${key}`,
        );
    }
    const session: Session = { values, revision: 0, config, lost };
    runInAction(() => {
      // [LAW:one-source-of-truth] Picks kept before settings had a layer
      // hold them. With no layer yet they are written into one; a layer with
      // a file is the store already. Either way the picks' file is told, so
      // it stops holding a setting.
      if (entries.some(([key]) => !values.has(key))) this.moved.put(sessionId);
      if (text === null)
        this.layered(
          sessionId,
          session,
          sessionConfigWith(session.config, settingPicksOf(settings)),
        );
      session.revision = ++this.head;
      this.sessions.set(sessionId, session);
      this.atom.reportChanged();
    });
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

  // A session not handed in picks nothing, as `get` reads nothing of it.
  picked(sessionId: SessionId): ReadonlySet<string> {
    this.atom.reportObserved();
    return new Set(
      picksOf(this.sessions.get(sessionId)?.config ?? NO_SESSION_CONFIG).keys(),
    );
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
  // changes nothing, and moves no session's place. A setting
  // its layer has no place for throws before anything is written: the click
  // that made it says why, and nothing holds a setting no file does.
  setBatch(
    sessionId: SessionId,
    pairs: ReadonlyArray<{ key: string; value: string }>,
  ): void {
    const session = this.handed(sessionId);
    if (!pairs.some(({ key, value }) => pickOf(session, key) !== value)) return;
    const layer = this.layerWith(
      session,
      pairs.filter(({ key }) => isSetting(key)),
    );
    runInAction(() => {
      for (const { key, value } of pairs)
        if (!isSetting(key)) session.values.set(key, value);
      this.layered(sessionId, session, layer);
      this.changed(sessionId, session);
      this.atom.reportChanged();
    });
  }

  clear(sessionId: SessionId, key: string): void {
    const session = this.handed(sessionId);
    if (pickOf(session, key) === null) return;
    runInAction(() => {
      // Clearing the active setting does not erase an unadopted historical value.
      if (!isSetting(key)) session.values.delete(key);
      const settings = new Map(picksOf(session.config));
      settings.delete(key);
      this.layered(
        sessionId,
        session,
        sessionConfigWith(session.config, settingPicksOf(settings)),
      );
      this.changed(sessionId, session);
      this.atom.reportChanged();
    });
  }

  // [LAW:single-enforcer] The host's word on a session's config layer: its
  // file as it now stands, read where the settings are (a hand edit, another
  // program's write, or the host's own merge of a write of ours). Its
  // settings are the session's, and every reader is told. False for a
  // session this renderer does not hold: the host heard the file before it
  // let go of the session, and its next hand-off reads the file again.
  configured(sessionId: SessionId, text: string | null): boolean {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return false;
    if (session.config.text === text) return true;
    runInAction(() => {
      session.config = readSessionConfig(text);
      this.changed(sessionId, session);
      this.atom.reportChanged();
    });
    return true;
  }

  // [LAW:one-source-of-truth] The host let go of the session (a retire, or
  // the removal of everything it kept of it), so nothing is held of it here
  // either, and nothing is written back of it: what was owed was drained by
  // the turn that owed it, and a write made now would be one to a session no
  // longer served, or to what is gone.
  release(sessionId: SessionId): void {
    this.moved.forget(sessionId);
    this.rewritten.delete(sessionId);
    if (!this.sessions.has(sessionId)) return;
    runInAction(() => {
      this.head++;
      this.sessions.delete(sessionId);
      this.atom.reportChanged();
    });
  }

  // [LAW:types-are-the-program] A session is held here only as the host
  // handed it in, from its files: a write to one it never handed has nothing
  // to write into, and throws, so its click says so and no bar draws a pick
  // no file holds.
  private handed(sessionId: SessionId): Session {
    const session = this.sessions.get(sessionId);
    if (session === undefined)
      throw new Error(
        `session ${JSON.stringify(sessionId)} was not assigned to this renderer; no data was written for the session`,
      );
    return session;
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
  // stands (null for one dropped), in the order they last moved. A session's settings are its config layer's, told beside these.
  drain(): StoreWrite[] {
    return this.moved.drain(
      (key): StoreWrite => ({
        kind: "put",
        store: "session-state",
        key,
        value: this.valuesOf(key),
      }),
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

  // The text of the session's layer once it holds `settings` over the ones it
  // has, or a throw that says why it cannot.
  private layerWith(
    session: Session,
    settings: ReadonlyArray<{ key: string; value: string }>,
  ): string | null {
    const taken = sessionConfigTaking(
      session.config,
      settings.map(({ key, value }): [string, string] => [key, value]),
    );
    if ("refused" in taken) throw new Error(taken.refused);
    return taken.text;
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

  // [LAW:single-enforcer] Every change of a session ends here. One left
  // holding nothing is still served, so it stays held; its picks' file is
  // told it holds none (`valuesOf`), so no empty entry persists.
  private changed(sessionId: SessionId, session: Session): void {
    session.revision = ++this.head;
    this.sessions.set(sessionId, session);
    this.told(sessionId);
  }

  private told(sessionId: SessionId): void {
    this.moved.put(sessionId);
  }
}
