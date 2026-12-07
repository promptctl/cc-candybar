// [LAW:single-enforcer] The host's one holder of a renderer's stored state:
// the profile's files, read when a session is handed to the renderer and
// written as its turns return writes. Nothing of a session's stored state is
// held here beyond the writes that have not landed; what is held is which
// sessions the renderer holds.

import {
  ephemeralSessionFile,
  toldStanding,
  type SessionFileStorage,
  type SessionPicks,
} from "./session-state-file.js";
import type { SessionHistory } from "../renderer-interface/history-storage.js";
import { runEach, throwAll } from "../utils/run-each.js";
import type {
  HandedSession,
  StoreWrite,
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

// Where a profile's stores are kept: its files, or nowhere.
export interface ProfileStorage {
  // Hears each session the storage's bound removed whole, so the renderer
  // that holds it is told.
  readonly removed: (listener: (session: SessionId) => void) => void;
  readonly session: SessionFileStorage<SessionPicks>;
  // Each session's config layer: the settings it picks.
  readonly config: SessionConfigStorage;
  readonly history: SessionFileStorage<SessionHistory>;
}

// What hears a config layer's file, and where what a hand-off's read could
// not use is said.
export interface StoreHearing {
  readonly watchers: Pick<WatcherRegistry, "acquire">;
  readonly log: DaemonLogger;
  readonly told: (standing: StoreStanding) => void;
  readonly reported: (reports: readonly StoreReport[]) => void;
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

export class ProfileStores {
  private readonly picks: SessionStore<SessionPicks>;
  private readonly history: SessionStore<SessionHistory>;
  private readonly configs: SessionConfigs;
  // [LAW:one-source-of-truth] Which sessions the renderer holds: each handed
  // in an input's slot and held until a `retire` or `session-removed` slot
  // lets go of it, or a start hands every session again.
  private readonly holding = new Map<SessionId, Holding>();
  private inputs = NOT_CONNECTED;
  private closed = false;

  constructor(
    private readonly storage: ProfileStorage,
    private readonly hearing: StoreHearing,
  ) {
    this.picks = this.saying("Session picks", storage.session);
    this.history = this.saying("Settings history", storage.history);
    this.configs = new SessionConfigs(
      storage.config,
      hearing.watchers,
      (session, text) => this.inputs.configured(session, text),
      hearing.log,
      hearing.told,
    );
    toldStanding("Session picks", storage.session, hearing.told);
    toldStanding("Settings history", storage.history, hearing.told);
    storage.removed((session) => {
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
  // its renderer is handed the copy as any session's files. The source's
  // files are in the profile of the renderer that served it. Whether the
  // target is new is one decision over every store: one a renderer holds, or
  // whose files hold anything or cannot be read, is not, and keeps its own.
  continued(source: ProfileStores, from: SessionId, to: SessionId): Continued {
    const target = [
      standingOf(this.picks.read(to)),
      standingOf(this.history.read(to)),
      standingOf(this.configs.read(to)),
    ];
    if (this.holding.has(to) || target.some((s) => s !== "absent"))
      return "not-new";
    const sources = [
      copied(source.picks, this.picks, from, to),
      copied(source.history, this.history, from, to),
      copied(source.configs, this.configs, from, to),
    ];
    return sources.includes("present")
      ? "copied"
      : sources.includes("unreadable")
        ? "source-unreadable"
        : "source-not-held";
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close: what is pending
  // lands, and what is written after it reaches no file, so it never lands
  // over the files a next daemon has taken up.
  async close(): Promise<void> {
    this.closed = true;
    this.configs.close();
    const closed = await Promise.allSettled([
      this.storage.session.flush(),
      this.storage.history.flush(),
    ]);
    throwAll(
      closed.flatMap((c) => (c.status === "rejected" ? [c.reason] : [])),
    );
  }

  private hand(session: SessionId): HandedSession {
    this.holding.set(session, "held");
    const stored = {
      picks: this.picks.read(session).value,
      config: this.configs.handed(session),
      history: this.history.read(session).value,
    };
    this.hearing.handed(session);
    return { session, stored };
  }

  // [LAW:no-silent-failure] A file store whose every read says what it could
  // not use to the bar, as a load's did.
  private saying<V>(
    store: string,
    storage: SessionFileStorage<V>,
  ): SessionStore<V> {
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
        this.picks.put(write.key, write.value);
        return;
      case "settings-history":
        this.history.put(write.key, write.value);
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
function copied<V>(
  source: SessionStore<V>,
  target: SessionStore<V>,
  from: SessionId,
  to: SessionId,
) {
  const read = source.read(from);
  if (read.value !== null) target.put(to, read.value);
  return standingOf(read);
}
