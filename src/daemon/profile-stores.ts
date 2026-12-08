// [LAW:single-enforcer] The host's one holder of a session's stored state:
// the session's files, read when a session is handed to a renderer and
// written as its turns return writes. Every renderer reads and writes the
// same files, so whichever renderer starts, or takes a session over, is
// handed the state the last one left. Nothing of a session's stored state is
// held here beyond the writes that have not landed; what each renderer's
// stores hold is which sessions it holds.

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
} from "../renderer-interface/interface.js";
import type { StoreReport, StoreStanding } from "./foundations/stored-file.js";
import type { SessionId } from "./foundations/session-id.js";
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
export interface ProfileStorage {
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

// What a renderer's stores hear besides: a session handed to it.
export interface RendererHearing extends StoreHearing {
  // [LAW:single-enforcer] A session handed to the renderer is retired by the
  // collector's sweep once nothing draws it, whatever handed it: a click, an
  // act's outcome or a request.
  readonly handed: (session: SessionId) => void;
}

// [LAW:one-source-of-truth] What the renderer holds of the profile moves
// only by what it is told. These are the two things that move it from
// outside its own turns, each handed to it as an input in its mailbox: a
// config layer's text it does not hold, and a session the storage removed.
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

// [LAW:dataflow-not-control-flow] A profile kept nowhere, for a daemon that
// keeps no files (the page): what is written is held while it runs, and
// nothing outlives it.
export const ephemeralProfile = (): ProfileStorage => ({
  removed: () => {},
  session: ephemeralSessionFile(),
  config: ephemeralSessionConfigs(),
  history: ephemeralSessionFile(),
  navigation: ephemeralSessionFile(),
  edit: ephemeralSessionFile(),
});

// [LAW:types-are-the-program] A session the renderer holds: `leaving` from
// when the storage's bound removed it until the `session-removed` input that
// tells the renderer is stamped in its slot. What it writes of a leaving
// session it wrote not knowing, so it is not taken: a removed session comes
// back by a new request of it, never by a write that was on its way.
type Holding = "held" | "leaving";

// [LAW:one-type-per-behavior] One of a session's stores, as a hand-off, a
// continuation and a turn's writes use each: the session as it stands, with
// what its read could not use already said where its file stands, and a
// value put. A put its file refuses is told by that file's standing, never
// thrown.
interface SessionStore<V> {
  read(session: SessionId): SessionRead<V>;
  put(session: SessionId, value: V | null): void;
}

// [LAW:one-source-of-truth] The sessions' files, one set for the host:
// every renderer's stores read and write these, so no renderer has state of
// its own to lose or to keep from another.
export class SessionStores {
  readonly picks: SessionStore<SessionPicks>;
  readonly history: SessionStore<SessionHistory>;
  readonly navigation: SessionStore<StoredNavigation>;
  readonly edit: SessionStore<StoredEdit>;

  constructor(
    readonly storage: ProfileStorage,
    private readonly hearing: Pick<StoreHearing, "told" | "reported">,
  ) {
    this.picks = this.saying("Session picks", storage.session);
    this.history = this.saying("Settings history", storage.history);
    this.navigation = this.saying("Menu visits", storage.navigation);
    this.edit = this.saying("Open edit", storage.edit);
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close, once every
  // renderer's stores have closed: what is pending lands.
  async close(): Promise<void> {
    const { session, history, navigation, edit } = this.storage;
    const closed = await Promise.allSettled(
      [session, history, navigation, edit].map((file) => file.flush()),
    );
    throwAll(
      closed.flatMap((c) => (c.status === "rejected" ? [c.reason] : [])),
    );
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
// which sessions it was handed, their config layers as it hears them, and
// its turns' writes, taken only of a session it holds.
export class ProfileStores {
  private readonly configs: SessionConfigs;
  // [LAW:one-source-of-truth] Which sessions the renderer holds: each handed
  // in an input's slot and held until a `retire` or `session-removed` slot
  // lets go of it, or a start hands every session again.
  private readonly holding = new Map<SessionId, Holding>();
  private inputs = NOT_CONNECTED;
  private closed = false;

  constructor(
    private readonly stores: SessionStores,
    private readonly hearing: RendererHearing,
  ) {
    this.configs = new SessionConfigs(
      stores.storage.config,
      hearing.watchers,
      (session, text) => this.inputs.configured(session, text),
      hearing.log,
      hearing.told,
    );
    stores.storage.removed((session) => {
      if (this.holding.get(session) !== "held") return;
      this.holding.set(session, "leaving");
      this.inputs.removed(session);
    });
  }

  // The renderer built over these stores, from when it can be told.
  connect(inputs: RendererInputs): void {
    this.inputs = inputs;
  }

  holds(session: SessionId): boolean {
    return this.holding.has(session);
  }

  // [LAW:single-enforcer] An input's move, made in the ledger as the input
  // is stamped in its slot, right before it is sent: what it lets go of, and
  // each session it hands in, read from its files (a write still on its way
  // first). The renderer makes the same move from the same two lists.
  moved(move: HoldingMove): Moved {
    switch (move.kind) {
      case "restart": {
        const released = [...this.holding.keys()];
        for (const session of released) this.released(session);
        return {
          released,
          handed: move.sessions.map((session) => this.hand(session)),
        };
      }
      case "ends":
        this.released(move.session);
        return { released: [move.session], handed: [] };
      case "names":
        return {
          released: [],
          handed:
            move.session === null || this.holding.has(move.session)
              ? []
              : [this.hand(move.session)],
        };
      case "heard":
        return { released: [], handed: [] };
    }
  }

  // The ledger lets go of a session: by an input that ends it, or because
  // the input that handed it was never answered. A renderer that took it
  // anyway is handed it again by the next input naming it, which replaces
  // what it holds with the same files, so a hand-off undone is never lost.
  released(session: SessionId): void {
    this.holding.delete(session);
    this.configs.released(session);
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
        const refusal = this.refusal(write.key);
        if (refusal === null) this.put(write);
        else
          this.hearing.log(
            refusal.level,
            `a ${write.store} write of session ${JSON.stringify(write.key)} was not taken: ${refusal.why}`,
          );
      }),
    );
  }

  // [LAW:single-enforcer] A session new to the host that continues another
  // starts from a copy of its source's files, made before it is handed, so
  // its renderer is handed the copy as any session's files. Whether the
  // target is new is one decision over every store: one a renderer holds, or
  // whose files hold anything or cannot be read, is not, and keeps its own.
  continued(from: SessionId, to: SessionId): Continued {
    const { picks, history, navigation, edit } = this.stores;
    const stores: ReadonlyArray<SessionStore<unknown>> = [
      picks,
      history,
      navigation,
      edit,
      this.configs,
    ];
    if (
      this.holding.has(to) ||
      stores.some((store) => standingOf(store.read(to)) !== "absent")
    )
      return "not-new";
    const sources = stores.map((store) => copied(store, from, to));
    return sources.includes("present")
      ? "copied"
      : sources.includes("unreadable")
        ? "source-unreadable"
        : "source-not-held";
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close: what this
  // renderer writes after it reaches no file, so it never lands over the
  // files a next daemon has taken up. The files' own close lands what is
  // pending (`SessionStores.close`).
  close(): void {
    this.closed = true;
    this.configs.close();
  }

  private hand(session: SessionId): HandedSession {
    this.holding.set(session, "held");
    const { picks, history, navigation, edit } = this.stores;
    const stored: StoredSession = {
      picks: picks.read(session).value,
      config: this.configs.handed(session),
      history: history.read(session).value,
      navigation: navigation.read(session).value,
      edit: edit.read(session).value,
    };
    this.hearing.handed(session);
    return { session, stored };
  }

  // Why a write of the session is not taken, or null for one that is.
  // [LAW:no-silent-failure] A write of a session the renderer was never
  // handed is the host's defect, so it is an error; the other two are the
  // way of a removal and a close.
  private refusal(session: SessionId): Refusal | null {
    if (this.closed)
      return {
        level: "warn",
        why: "it was written after the daemon's close, so it reached no file",
      };
    switch (this.holding.get(session)) {
      case "held":
        return null;
      case "leaving":
        return {
          level: "info",
          why: "its directory was removed before its renderer heard, so it is lost on purpose",
        };
      case undefined:
        return { level: "error", why: "the renderer was never handed it" };
    }
  }

  private put(write: StoreWrite): void {
    switch (write.store) {
      case "session-config":
        this.configs.take(write);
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

interface Refusal {
  readonly level: "info" | "warn" | "error";
  readonly why: string;
}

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
