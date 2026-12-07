// [LAW:single-enforcer] The host's one holder of a renderer's stored state: the
// profile's stores, read once as the daemon serves, held in memory, handed to
// every renderer it builds, and moved only by the stored writes the renderer's
// turns return, each written behind to its file.

import {
  ephemeralSessionFile,
  type SessionFileStorage,
  type SessionPicks,
} from "./session-state-file.js";
import type { SessionHistory } from "../renderer-interface/history-storage.js";
import { runEach, throwAll } from "../utils/run-each.js";
import type {
  StoredState,
  StoreWrite,
} from "../renderer-interface/stored-state.js";
import type { Timekeeper } from "../time.js";
import { HeldFile, type HeldChange } from "./held-file.js";
import type { StoreReport, StoreStanding } from "./foundations/stored-file.js";
import type { SessionId } from "./foundations/session-id.js";
import type { WatcherRegistry } from "./cache/watchers.js";
import type { DaemonLogger } from "../utils/logger.js";
import {
  SessionConfigs,
  ephemeralSessionConfigs,
  type SessionConfigStorage,
} from "./session-configs.js";

// Where a profile's stores are kept: its files, or nowhere.
export interface ProfileStorage {
  // Hears each session the storage's bound removed whole, so the renderer
  // that holds it is told.
  readonly removed: (listener: (session: SessionId) => void) => void;
  // The session is in use now, so the storage's bound does not take it.
  readonly heard: (session: SessionId) => void;
  readonly session: SessionFileStorage<SessionPicks>;
  // Each session's config layer: the settings it picks.
  readonly config: SessionConfigStorage;
  readonly history: SessionFileStorage<SessionHistory>;
}

// What hears a config layer's file.
export interface ConfigHearing {
  readonly watchers: Pick<WatcherRegistry, "acquire">;
  readonly log: DaemonLogger;
}

// [LAW:one-source-of-truth] What the renderer holds of the profile moves
// only by what it is told. These are the two things that move it from
// outside its own turns, each handed to it as an input in its mailbox: a
// config layer's text it does not hold, and a session the storage removed,
// which settles once the renderer's turn for it has.
export interface RendererInputs {
  readonly configured: (session: SessionId, text: string | null) => void;
  readonly removed: (session: SessionId) => Promise<unknown>;
}

// [LAW:no-ambient-temporal-coupling] Before a renderer is connected nothing
// holds the profile but these stores, and its start reads them as they then
// stand, so there is nobody to tell.
const NOT_CONNECTED: RendererInputs = {
  configured: () => {},
  removed: () => Promise.resolve(),
};

// [LAW:dataflow-not-control-flow] A profile kept nowhere, for a daemon that
// keeps no files (the page): nothing is read at its start and nothing
// outlives it. A config layer is held while it runs, since the renderer's
// write of one is answered with the layer as it stands.
export const ephemeralProfile = (): ProfileStorage => ({
  removed: () => {},
  heard: () => {},
  session: ephemeralSessionFile(),
  config: ephemeralSessionConfigs(),
  history: ephemeralSessionFile(),
});

export class HeldStores {
  // [LAW:one-source-of-truth] Each store's order is its renderer's: the
  // renderer's writes and hearings move these. A session leaves one when its
  // renderer drops it, or when the storage's bound removes its directory.
  private readonly sessions: HeldFile<SessionPicks>;
  private readonly history: HeldFile<SessionHistory>;
  private readonly configs: SessionConfigs;
  private inputs = NOT_CONNECTED;
  // [LAW:no-ambient-temporal-coupling] The sessions the storage removed that
  // the renderer has yet to hear of. What it writes of one meanwhile it wrote
  // not knowing, so it is not taken: a removed session comes back by a new
  // request of it, never by a write that was on its way.
  private readonly leaving = new Set<SessionId>();

  constructor(
    private readonly storage: ProfileStorage,
    clock: Pick<Timekeeper, "after">,
    told: (standing: StoreStanding) => void,
    private readonly hearing: ConfigHearing,
  ) {
    this.configs = new SessionConfigs(
      storage.config,
      hearing.watchers,
      (session, text) => this.inputs.configured(session, text),
      hearing.log,
      told,
    );
    storage.removed((session) => {
      this.leaving.add(session);
      const heard = (): void => void this.leaving.delete(session);
      void this.inputs.removed(session).then(heard, heard);
    });
    this.sessions = new HeldFile("Session picks", storage.session, clock, told);
    this.history = new HeldFile(
      "Settings history",
      storage.history,
      clock,
      told,
    );
  }

  // The renderer built over these stores, from when it can be told.
  connect(inputs: RendererInputs): void {
    this.inputs = inputs;
  }

  // [LAW:no-ambient-temporal-coupling] Read once the daemon serves, so a
  // daemon that won the socket reads what the one before it flushed in its
  // close.
  load(): readonly StoreReport[] {
    this.configs.load();
    return [this.sessions.load().report, this.history.load().report];
  }

  // What a renderer built now is built from: what each file's load and each
  // renderer's write already parsed, assembled.
  // [LAW:locality-or-seam] The boot crosses to the renderer as JSON, so each
  // store goes as a record, and the renderer reads recency off its key order.
  // That order holds only because the session-id parse refuses an id that a
  // record would reorder (an array index), and `__proto__`, which the
  // records the renderer's lanes (renderer/main.ts) and the frame feed's
  // viewers (frame-feed.ts) are filled by assignment would take as their
  // prototype.
  current(): StoredState {
    return {
      sessions: Object.fromEntries(this.sessions.entries()),
      configs: this.configs.current(),
      history: Object.fromEntries(this.history.entries()),
    };
  }

  // A turn's stored writes, in the order it made them, each store's saved
  // once. [LAW:no-silent-failure] A write a file refuses is told by its
  // storage where it lands (the history's at once, the others behind), and
  // the file stands behind on every bar until a write lands. A store whose
  // taking throws anyway throws once every store has taken its share. The
  // renderer holds the refused write too, and the store's next write saves
  // the copy held here whole.
  take(writes: readonly StoreWrite[]): void {
    const sessions: Array<HeldChange<SessionPicks>> = [];
    const history: Array<HeldChange<SessionHistory>> = [];
    const configs: Array<Extract<StoreWrite, { store: "session-config" }>> = [];
    const taken = writes.filter((write) => !this.leaving.has(write.key));
    // [LAW:nothing-unseen] A value written for a removed session is lost on
    // purpose, and the log says whose.
    const lost = new Set(
      writes
        .filter((write) => !taken.includes(write))
        .filter((write) => write.kind === "put" && write.value !== null)
        .map((write) => write.key),
    );
    for (const session of lost)
      this.hearing.log(
        "info",
        `a write of session ${JSON.stringify(session)} was not taken: its directory was removed before its renderer heard`,
      );
    // [LAW:no-ambient-temporal-coupling] Every session the turn wrote is in
    // use now, before any of its writes can cross the bound, so the bound
    // takes none of them for another's.
    for (const { key } of taken) this.storage.heard(key);
    for (const write of taken)
      switch (write.store) {
        case "session-config":
          configs.push(write);
          break;
        case "session-state":
          sessions.push(write);
          break;
        case "settings-history":
          history.push(write);
          break;
        default:
          write satisfies never;
      }
    // [LAW:single-enforcer] Each store its own error boundary (`runEach`).
    runEach([
      () => {
        for (const write of configs) this.configs.put(write);
      },
      () => this.sessions.take(sessions),
      () => this.history.take(history),
    ]);
  }

  // A session with requests: its config layer's file is heard while it has.
  follow(session: SessionId): void {
    this.configs.follow(session);
  }

  unfollow(session: SessionId): void {
    this.configs.unfollow(session);
  }

  // [LAW:no-ambient-temporal-coupling] The daemon's close: what is pending
  // lands, and what is written after it (a render that was awaiting, a run
  // settling) stays in memory, so it never lands over the files a next
  // daemon has taken up.
  async close(): Promise<void> {
    this.configs.close();
    const closed = await Promise.allSettled([
      this.sessions.close(),
      this.history.close(),
    ]);
    throwAll(
      closed.flatMap((c) => (c.status === "rejected" ? [c.reason] : [])),
    );
  }
}
