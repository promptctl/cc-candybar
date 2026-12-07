import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { ConfigHearing } from "../../src/daemon/held-stores";
import type { SessionFileStorage } from "../../src/daemon/session-state-file";
import {
  Landings,
  type Dropped,
  type Landed,
} from "../../src/daemon/foundations/stored-file";

// What a per-session file in memory reads as: none, its sessions and what
// the load dropped of them, or files that could not be listed.
export type HeldRead<V> =
  | { readonly kind: "absent" }
  | {
      readonly kind: "ok";
      readonly sessions: ReadonlyMap<SessionId, V>;
      readonly dropped?: readonly Dropped[];
    }
  | { readonly kind: "refused"; readonly reason: string };

// A per-session file in memory: what it reads as, every save, every flush.
export function heldStorage<V>(
  read: HeldRead<V> = { kind: "absent" },
  options: {
    readonly file?: string;
    readonly save?: (snapshot: ReadonlyMap<SessionId, V>) => void;
    readonly flush?: () => Promise<void>;
  } = {},
) {
  const file = options.file ?? "/state/store.json";
  const saves: Array<ReadonlyMap<SessionId, V>> = [];
  let flushes = 0;
  const landings = new Landings();
  const evictions: Array<(session: SessionId) => void> = [];
  const storage: SessionFileStorage<V> = {
    file,
    observe: () =>
      read.kind === "ok"
        ? {
            sessions: read.sessions,
            found: {
              kind: "read",
              sessions: read.sessions.size,
              dropped: read.dropped ?? [],
            },
          }
        : { sessions: new Map(), found: read },
    evicted: (listener) => void evictions.push(listener),
    save: (snapshot) => {
      options.save?.(snapshot);
      saves.push(new Map(snapshot));
    },
    landed: (listener) => landings.listen(listener),
    flush: () => {
      flushes += 1;
      return options.flush?.() ?? Promise.resolve();
    },
  };
  // What a write of this file came to, as its storage tells the holder.
  const land = (landed: Landed): void => void landings.tell(landed);
  // The storage removed a session whole, as its bound does.
  const evict = (session: SessionId): void =>
    evictions.forEach((listener) => listener(session));
  return { storage, saves, flushes: () => flushes, land, evict };
}

// A profile's config layers heard by nothing: no file is watched, and a text
// the renderer does not hold goes nowhere.
export const NOT_HEARD: ConfigHearing = {
  watchers: {
    acquire: () => ({
      release: () => {},
      observed: () => {},
      deaf: [],
      ridesStream: false,
    }),
  },
  log: () => {},
};
