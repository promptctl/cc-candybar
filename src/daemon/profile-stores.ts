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
import type { StoreReport, StoreStanding } from "./foundations/stored-file.js";
import type { SessionId } from "./foundations/session-id.js";
import type { WatcherRegistry } from "./cache/watchers.js";
import type { DaemonLogger } from "../utils/logger.js";
import {
  SessionConfigs,
  ephemeralSessionConfigs,
  type SessionConfigStorage,
} from "./session-configs.js";
import type { SessionRead } from "./session-dirs.js";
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

// [LAW:types-are-the-program] A session the renderer holds: `leaving` once
// the storage's bound removed it and until the renderer's turn for that
// lands. What it writes of a leaving session it wrote not knowing, so it is
// not taken: a removed session comes back by a new request of it, never by
// a write that was on its way.
type Holding = "held" | "leaving";

export class ProfileStores {
  private readonly picks: SessionFileStorage<SessionPicks>;
  private readonly history: SessionFileStorage<SessionHistory>;
  private readonly configs: SessionConfigs;
  // [LAW:one-source-of-truth] Which sessions the renderer holds: each handed
  // in an input's slot and held until a `retire` or `session-removed` slot
  // lets go of it, or a start hands every session again.
  private readonly holding = new Map<SessionId, Holding>();
  private inputs = NOT_CONNECTED;
  private closed = false;

  constructor(
    storage: ProfileStorage,
    private readonly hearing: StoreHearing,
  ) {
    this.picks = storage.session;
    this.history = storage.history;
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

  // [LAW:single-enforcer] The session an input names, handed with it when
  // the renderer does not hold it: read from its files (a write still on its
  // way first) as the input's slot comes up. Null for a session it holds.
  handOff(session: SessionId): HandedSession | null {
    return this.holding.has(session) ? null : this.hand(session);
  }

  // [LAW:no-ambient-temporal-coupling] A renderer's start: it holds nothing
  // yet, so every session it is started with is handed whole, and none it
  // held before is held any longer.
  started(sessions: readonly SessionId[]): readonly HandedSession[] {
    for (const session of [...this.holding.keys()]) this.released(session);
    return sessions.map((session) => this.hand(session));
  }

  // The renderer let go of the session in the slot of its `retire` or
  // `session-removed`.
  released(session: SessionId): void {
    this.holding.delete(session);
    this.configs.released(session);
  }

  // [LAW:single-enforcer] A turn's stored writes, in the order it made them,
  // each to its session's file. [LAW:no-silent-failure] A write a file
  // refuses is told by its storage where it lands, and the file stands
  // behind on every bar until a write lands. A write of a session the
  // renderer does not hold is not taken, and the log says whose. A write
  // whose taking throws anyway throws once every write has been taken.
  take(writes: readonly StoreWrite[]): void {
    const untaken = new Map<SessionId, Refusal>();
    runEach(
      writes.map((write) => () => {
        const refusal = this.refusal(write.key);
        if (refusal === null) this.put(write);
        else if (write.value !== null) untaken.set(write.key, refusal);
      }),
    );
    for (const [session, { level, why }] of untaken)
      this.hearing.log(
        level,
        `a write of session ${JSON.stringify(session)} was not taken: ${why}`,
      );
  }

  // [LAW:single-enforcer] A session new to the host that continues another
  // starts from a copy of its source's files, made before it is handed, so
  // its renderer is handed the copy as any session's files. Whether it is new
  // is one decision over every store: one that holds anything of it is not,
  // and keeps its own.
  continued(from: SessionId, to: SessionId): Continued {
    const target = this.read(to);
    if (
      target.picks.value !== null ||
      target.history.value !== null ||
      this.configs.holds(to)
    )
      return "not-new";
    const source = this.read(from);
    const config = this.configs.copy(from, to);
    if (source.picks.value !== null) this.picks.put(to, source.picks.value);
    if (source.history.value !== null)
      this.history.put(to, source.history.value);
    return source.picks.value !== null ||
      source.history.value !== null ||
      config
      ? "copied"
      : "source-not-held";
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close: what is pending
  // lands, and what is written after it reaches no file, so it never lands
  // over the files a next daemon has taken up.
  async close(): Promise<void> {
    this.closed = true;
    this.configs.close();
    const closed = await Promise.allSettled([
      this.picks.flush(),
      this.history.flush(),
    ]);
    throwAll(
      closed.flatMap((c) => (c.status === "rejected" ? [c.reason] : [])),
    );
  }

  private hand(session: SessionId): HandedSession {
    this.holding.set(session, "held");
    const { picks, history } = this.read(session);
    const config = this.configs.handed(session);
    // [LAW:no-silent-failure] What a read could not use reaches the bar, as
    // a load's did.
    this.hearing.reported(
      [
        { store: "Session picks", file: this.picks.file, read: picks },
        { store: "Settings history", file: this.history.file, read: history },
      ].flatMap(({ store, file, read }): StoreReport[] =>
        read.dropped.length === 0
          ? []
          : [
              {
                store,
                file,
                found: {
                  kind: "read",
                  sessions: read.value === null ? 0 : 1,
                  dropped: read.dropped,
                },
              },
            ],
      ),
    );
    this.hearing.handed(session);
    return {
      session,
      stored: { picks: picks.value, config, history: history.value },
    };
  }

  private read(session: SessionId): {
    readonly picks: SessionRead<SessionPicks>;
    readonly history: SessionRead<SessionHistory>;
  } {
    return {
      picks: this.picks.read(session),
      history: this.history.read(session),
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
        this.configs.put(write);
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
