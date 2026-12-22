// [LAW:single-enforcer] The host's one holder of a session's stored state:
// the session's files, read when a session is handed to a renderer and
// written as its turns return writes. Every renderer reads and writes the
// same files, and one renderer holds a session at a time, so whichever
// renderer starts, or takes a session over, is handed the state the last one
// left. During an upgrade a replacement can read ahead without taking a hold.

import { compareStructural } from "mobx";
import {
  ephemeralSessionFile,
  toldStanding,
  type SessionFileStorage,
  type SessionPicks,
} from "./session-state-file.js";
import type { SessionHistory } from "../renderer-interface/history-storage.js";
import type { StoredNavigation } from "../renderer-interface/navigation-storage.js";
import type { StoredEdit } from "../renderer-interface/edit-storage.js";
import { runEach, throwAll } from "../utils/run-each.js";
import type {
  HandedSession,
  StoreWrite,
  StoredSession,
} from "../renderer-interface/stored-state.js";
import type {
  EventInput,
  HoldingMove,
  SessionPickChange,
} from "../renderer-interface/interface.js";
import type { StoreReport, StoreStanding } from "./foundations/stored-file.js";
import type { SessionId } from "./foundations/session-id.js";
import type { RendererName } from "./foundations/renderer-name.js";
import type { WatcherRegistry } from "./cache/watchers.js";
import type { DaemonLogger } from "../utils/logger.js";
import {
  SessionConfigs,
  ephemeralSessionConfigs,
  type SessionConfigStorage,
} from "./session-configs.js";
import { standingOf, type SessionRead } from "./session-dirs.js";
import type { Continued } from "./session-continuity.js";

// Where the sessions' stores are kept: their files, or nowhere.
export interface SessionStorage {
  // Hears each session the storage's bound removed whole, so the renderer
  // that holds it is told.
  readonly removed: (listener: (session: SessionId) => void) => void;
  readonly session: SessionFileStorage<SessionPicks>;
  // Each session's config layer: the settings it picks.
  readonly config: SessionConfigStorage;
  readonly history: SessionFileStorage<SessionHistory>;
  readonly navigation: SessionFileStorage<StoredNavigation>;
  readonly edit: SessionFileStorage<StoredEdit>;
}

// What hears a config layer's file, and where what a hand-off's read could
// not use is said.
export interface StoreHearing {
  readonly watchers: Pick<WatcherRegistry, "acquire">;
  readonly log: DaemonLogger;
  readonly told: (standing: StoreStanding) => void;
  readonly reported: (reports: readonly StoreReport[]) => void;
}

// What a renderer's stores hear: a session handed to it.
export interface RendererHearing {
  readonly log: DaemonLogger;
  // [LAW:single-enforcer] A session handed to the renderer is retired by the
  // collector's sweep once nothing draws it, whatever handed it: a click, an
  // act's outcome or a request.
  readonly handed: (session: SessionId) => void;
  // [LAW:no-silent-failure] A change the person made that did not land, said
  // on the bar, so they can make it again.
  readonly lost: (text: string) => void;
}

// [LAW:one-source-of-truth] What a renderer holds of a session moves only
// by what it is told. These are the two things that move it from outside its
// own turns, each handed to it as an input in its mailbox: a config layer's
// text it does not hold, and a session the storage removed.
export interface RendererInputs {
  readonly configured: (session: SessionId, text: string | null) => void;
  readonly removed: (session: SessionId) => void;
}

// [LAW:no-ambient-temporal-coupling] Before a renderer is connected it holds
// no session, so there is nobody to tell.
const NOT_CONNECTED: RendererInputs = {
  configured: () => {},
  removed: () => {},
};

// [LAW:dataflow-not-control-flow] Sessions kept nowhere, for a daemon that
// keeps no files (the page): what is written is held while it runs, and
// nothing outlives it.
export const ephemeralSessionStorage = (): SessionStorage => ({
  removed: () => {},
  session: ephemeralSessionFile(),
  config: ephemeralSessionConfigs(),
  history: ephemeralSessionFile(),
  navigation: ephemeralSessionFile(),
  edit: ephemeralSessionFile(),
});

// [LAW:types-are-the-program] A session's hold: the renderer whose writes
// land on its files, `leaving` from when the storage's bound removed it until
// the `session-removed` input that tells that renderer is stamped in its
// slot. What it writes of a leaving session it wrote not knowing, so it is
// not taken: a removed session comes back by a new request of it, never by a
// write that was on its way.
interface Hold {
  readonly holder: RendererStores;
  leaving: boolean;
}

// [LAW:one-type-per-behavior] One of a session's stores, as a hand-off, a
// continuation and a turn's writes use each: the session as it stands, with
// what its read could not use already said where its file stands, and a
// value put. A put its file refuses is told by that file's standing, never
// thrown.
interface SessionStore<V> {
  read(session: SessionId): SessionRead<V>;
  put(session: SessionId, value: V | null): void;
}

// [LAW:one-source-of-truth] The sessions' files and who holds each, one set
// for the host: every renderer's stores read and write these, so no renderer
// has state of its own to lose or to keep from another.
export class SessionStores {
  readonly picks: SessionStore<SessionPicks>;
  readonly history: SessionStore<SessionHistory>;
  readonly navigation: SessionStore<StoredNavigation>;
  readonly edit: SessionStore<StoredEdit>;
  readonly configs: SessionConfigs;
  // [LAW:single-enforcer] Which renderer holds each session: the one its
  // requests go to, from its hand-off there. Any other renderer an input
  // names the session to (a click on a link it drew before the session
  // moved, an act of its own finishing) is handed the files to answer from,
  // and none of its writes lands, so two renderers never write one session's
  // files over each other.
  private readonly holds = new Map<SessionId, Hold>();

  constructor(
    private readonly storage: SessionStorage,
    private readonly hearing: StoreHearing,
    // [LAW:one-source-of-truth] The renderer the session's requests go to:
    // the host's route.
    readonly ownerOf: (session: SessionId) => RendererName | null,
  ) {
    this.picks = this.saying("Session picks", storage.session);
    this.history = this.saying("Settings history", storage.history);
    this.navigation = this.saying("Menu visits", storage.navigation);
    this.edit = this.saying("Open edit", storage.edit);
    // A layer's file is heard only while a renderer holds its session, so
    // what is heard goes to that renderer.
    this.configs = new SessionConfigs(
      storage.config,
      hearing.watchers,
      (session, text) =>
        this.holdOf(session).holder.inputs.configured(session, text),
      hearing.log,
      hearing.told,
    );
    storage.removed((session) => {
      const hold = this.holds.get(session);
      if (hold === undefined || hold.leaving) return;
      hold.leaving = true;
      hold.holder.inputs.removed(session);
    });
  }

  // The session's hold, if a renderer has it.
  holding(session: SessionId): Hold | undefined {
    return this.holds.get(session);
  }

  // [LAW:single-enforcer] The session handed to `to`, read from its files (a
  // write still on its way first). A hand-off to the renderer its requests
  // go to takes the hold from any renderer that had it. [LAW:nothing-unseen]
  // A hold taken from another renderer is said, since what that one writes
  // of it from here on is refused.
  hand(session: SessionId, to: RendererStores): StoredSession {
    const holds = this.ownerOf(session) === to.name;
    if (holds) {
      const from = this.holds.get(session)?.holder;
      if (from !== undefined && from !== to)
        this.hearing.log(
          "info",
          `session ${JSON.stringify(session)} moved from renderer ${from.name} to ${to.name}`,
        );
      this.holds.set(session, { holder: to, leaving: false });
    }
    const picks = this.picks.read(session).value;
    return {
      picks,
      // Only the holder hears the layer's file, so what is heard always has
      // a renderer to go to.
      config: holds
        ? this.configs.handed(session, picks)
        : this.configs.read(session).value,
      history: this.history.read(session).value,
      navigation: this.navigation.read(session).value,
      edit: this.edit.read(session).value,
    };
  }

  // `by` lets go of the session. A renderer the hold was taken from has
  // nothing of it to let go of here.
  release(session: SessionId, by: RendererStores): void {
    if (this.holds.get(session)?.holder !== by) return;
    this.holds.delete(session);
    this.configs.released(session);
  }

  // [LAW:single-enforcer] A session new to the host that continues another
  // starts from a copy of its source's files, made before it is handed, so
  // its renderer is handed the copy as any session's files. Whether the
  // target is new is one decision over every store: one a renderer holds, or
  // whose files hold anything or cannot be read, is not, and keeps its own.
  continued(from: SessionId, to: SessionId): Continued {
    const stores: ReadonlyArray<SessionStore<unknown>> = [
      this.picks,
      this.history,
      this.navigation,
      this.edit,
      this.configs,
    ];
    if (
      this.holds.has(to) ||
      stores.some((store) => standingOf(store.read(to)) !== "absent")
    )
      return "not-new";
    const sources = stores.map((store) => copied(store, from, to));
    return sources.includes("present")
      ? "copied"
      : sources.includes("unreadable")
        ? "source-unreadable"
        : "source-empty";
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close, once every
  // renderer's stores have closed: what is heard stops, and what is pending
  // lands.
  async close(): Promise<void> {
    this.configs.close();
    await this.flush();
  }

  async flush(): Promise<void> {
    const { session, history, navigation, edit } = this.storage;
    const closed = await Promise.allSettled(
      [session, history, navigation, edit].map((file) => file.flush()),
    );
    throwAll(
      closed.flatMap((c) => (c.status === "rejected" ? [c.reason] : [])),
    );
  }

  private holdOf(session: SessionId): Hold {
    const hold = this.holds.get(session);
    if (hold === undefined)
      throw new Error(
        `session ${JSON.stringify(session)}'s config layer was heard with no renderer holding it`,
      );
    return hold;
  }

  // [LAW:no-silent-failure] A file store whose every read says what it could
  // not use to the bar, as a load's did, and whose every write that does not
  // land is told where it stands.
  private saying<V>(
    store: string,
    storage: SessionFileStorage<V>,
  ): SessionStore<V> {
    toldStanding(store, storage, this.hearing.told);
    return {
      read: (session) => {
        const read = storage.read(session);
        this.hearing.reported(
          read.dropped.length === 0
            ? []
            : [
                {
                  store,
                  file: storage.file,
                  found: {
                    kind: "read",
                    sessions: read.value === null ? 0 : 1,
                    dropped: read.dropped,
                  },
                },
              ],
        );
        return read;
      },
      put: (session, value) => storage.put(session, value),
    };
  }
}

// [LAW:single-enforcer] What one renderer holds of the sessions' stores:
// which sessions it was handed, and its turns' writes, taken only of a
// session whose hold it has.
export class RendererStores {
  // [LAW:one-source-of-truth] Which sessions the renderer holds in its
  // memory: each handed in an input's slot and held until a `retire` or
  // `session-removed` slot lets go of it, or a start hands every session
  // again. Whether its writes land is the host's hold (`SessionStores`).
  private readonly holding = new Set<SessionId>();
  private readonly previews = new Map<SessionId, StoredSession>();
  #inputs = NOT_CONNECTED;
  private closed = false;

  constructor(
    readonly name: RendererName,
    private readonly stores: SessionStores,
    private readonly hearing: RendererHearing,
  ) {}

  get inputs(): RendererInputs {
    return this.#inputs;
  }

  // The renderer built over these stores, from when it can be told.
  connect(inputs: RendererInputs): void {
    this.#inputs = inputs;
  }

  holds(session: SessionId): boolean {
    return this.holding.has(session);
  }

  // [LAW:single-enforcer] An input's move, made in the ledger as the input
  // is stamped in its slot, right before it is sent: what it lets go of, and
  // each session it hands in, read from its files. The renderer makes the
  // same move from the same two lists.
  moved(move: HoldingMove): Moved {
    switch (move.kind) {
      case "restart": {
        const released = [...this.holding];
        for (const session of released) this.released(session);
        return {
          released,
          handed: move.sessions.map((session) => this.hand(session)),
        };
      }
      case "ends":
        this.released(move.session);
        return { released: [move.session], handed: [] };
      case "names": {
        // [LAW:dataflow-not-control-flow] A session whose hold is another
        // renderer's, or nobody's, is let go of and handed again: what the
        // renderer held of it is replaced by the files as they stand, and
        // the hold is taken if its requests go here.
        const { session } = move;
        if (session === null || this.stores.holding(session)?.holder === this)
          return { released: [], handed: [] };
        // [LAW:no-ambient-temporal-coupling] The first real hand reads the
        // files after the predecessor flushed. Replacing identical settings
        // would invalidate every open view for each returning session.
        const preview = this.previews.get(session);
        this.previews.delete(session);
        const handed = this.hand(session);
        return preview && compareStructural(preview, handed.stored)
          ? { released: [], handed: [] }
          : { released: [session], handed: [handed] };
      }
      case "heard":
        return { released: [], handed: [] };
    }
  }

  // The ledger lets go of a session: by an input that ends it, or because
  // the input that handed it was never answered. A renderer that took it
  // anyway is handed it again by the next input naming it, which replaces
  // what it holds with the same files, so a hand-off undone is never lost.
  released(session: SessionId): void {
    this.previews.delete(session);
    this.holding.delete(session);
    this.stores.release(session, this);
  }

  // [LAW:single-enforcer] A turn's stored writes, in the order it made them,
  // each to its session's file. [LAW:no-silent-failure] A write a file
  // refuses is told by its storage where it lands, and the file stands
  // behind on every bar until a write lands. A write this does not take is
  // said as it is refused, whatever its value and whatever a later write
  // throws. A write whose taking throws anyway throws once every write has
  // been taken.
  take(writes: readonly StoreWrite[]): void {
    runEach(
      writes.map((write) => () => {
        // A migration during a private start has to be made again by
        // the owner. Only that turn can persist it.
        if (this.stores.ownerOf(write.key) === null) {
          this.previews.delete(write.key);
          return;
        }
        const refusal = this.refusal(write.key);
        if (refusal === null) {
          this.put(write);
          return;
        }
        const text = `renderer ${this.name}'s ${write.store} write of session ${JSON.stringify(write.key)} was not taken: ${refusal.why}`;
        switch (refusal.said) {
          case "log":
            this.hearing.log(refusal.level, text);
            return;
          case "bar":
            this.hearing.lost(text);
            return;
        }
      }),
    );
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close: what this
  // renderer writes after it reaches no file, so it never lands over the
  // files a next daemon has taken up. The files' own close lands what is
  // pending (`SessionStores.close`).
  close(): void {
    this.closed = true;
  }

  private hand(session: SessionId): HandedSession {
    this.holding.add(session);
    const stored = this.stores.hand(session, this);
    if (this.stores.ownerOf(session) === null)
      this.previews.set(session, stored);
    this.hearing.handed(session);
    return { session, stored };
  }

  prepareSettings(session: SessionId, changes: readonly SessionPickChange[]) {
    const refusal = this.refusal(session);
    if (refusal !== null) throw new Error(refusal.why);
    return this.stores.configs.prepare(session, changes);
  }

  // Why a write of the session is not taken, or null for one that is.
  // [LAW:no-silent-failure] A write of a session the renderer was never
  // handed is the host's defect, so it is an error in the log; a removal and
  // a close are their way. A write the session's move cost is the person's
  // change, so it is said on the bar.
  private refusal(session: SessionId): Refusal | null {
    if (this.closed)
      return {
        said: "log",
        level: "warn",
        why: "it was written after the daemon's close, so it reached no file",
      };
    if (!this.holding.has(session))
      return {
        said: "log",
        level: "error",
        why: "the renderer was never handed it",
      };
    const hold = this.stores.holding(session);
    if (hold?.holder !== this || this.stores.ownerOf(session) !== this.name)
      return {
        said: "bar",
        why: `the session's requests go to renderer ${this.stores.ownerOf(session)}, whose writes are the ones that land; make the change again on the bar as it is drawn now`,
      };
    return hold.leaving
      ? {
          said: "log",
          level: "info",
          why: "its directory was removed before its renderer heard, so it is lost on purpose",
        }
      : null;
  }

  private put(write: StoreWrite): void {
    switch (write.store) {
      case "session-config":
        this.stores.configs.take(write);
        return;
      case "session-state":
        this.stores.picks.put(write.key, write.value);
        return;
      case "settings-history":
        this.stores.history.put(write.key, write.value);
        return;
      case "navigation":
        this.stores.navigation.put(write.key, write.value);
        return;
      case "edit":
        this.stores.edit.put(write.key, write.value);
        return;
    }
  }
}

// [LAW:types-are-the-program] Where a refusal is said: the log, at its
// level, or the bar.
type Refusal =
  | {
      readonly said: "log";
      readonly level: "info" | "warn" | "error";
      readonly why: string;
    }
  | { readonly said: "bar"; readonly why: string };

// What an input's move hands the renderer and lets it go of.
type Moved = Pick<EventInput, "released" | "handed">;

// One store's session copied from the source's file to the target's: the
// source's standing, `present` for one copied. A target that refuses the copy
// stands on the bar by its own file, as any write it refuses does.
function copied<V>(store: SessionStore<V>, from: SessionId, to: SessionId) {
  const read = store.read(from);
  if (read.value !== null) store.put(to, read.value);
  return standingOf(read);
}
