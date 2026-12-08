import type { SessionId } from "../../src/daemon/foundations/session-id";
import type {
  RendererHearing,
  StoreHearing,
} from "../../src/daemon/session-stores";
import type { ListedSessionFileStorage } from "../../src/daemon/session-state-file";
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

// One session's value as a holder put it (null drops it).
export interface HeldPut<V> {
  readonly session: SessionId;
  readonly value: V | null;
}

// A per-session file in memory: what it reads as, every put, and every
// session as it stood after each put, every flush.
export function heldStorage<V>(
  read: HeldRead<V> = { kind: "absent" },
  options: {
    readonly file?: string;
    readonly put?: (session: SessionId, value: V | null) => void;
    readonly flush?: () => Promise<void>;
  } = {},
) {
  const file = options.file ?? "/state/store.json";
  const held = new Map<SessionId, V>(read.kind === "ok" ? read.sessions : []);
  const dropped = read.kind === "ok" ? (read.dropped ?? []) : [];
  const puts: Array<HeldPut<V>> = [];
  const saves: Array<ReadonlyMap<SessionId, V>> = [];
  let flushes = 0;
  const landings = new Landings();
  const evictions: Array<(session: SessionId) => void> = [];
  const storage: ListedSessionFileStorage<V> = {
    file,
    observe: () =>
      read.kind === "ok"
        ? {
            sessions: read.sessions,
            found: { kind: "read", dropped },
          }
        : { sessions: new Map(), found: read },
    read: (session) => ({
      value: held.get(session) ?? null,
      dropped: dropped.filter((d) => d.session === session),
    }),
    evicted: (listener) => void evictions.push(listener),
    put: (session, value) => {
      options.put?.(session, value);
      puts.push({ session, value });
      if (value === null) held.delete(session);
      else held.set(session, value);
      saves.push(new Map(held));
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
  const evict = (session: SessionId): void => {
    held.delete(session);
    evictions.forEach((listener) => listener(session));
  };
  return { storage, puts, saves, flushes: () => flushes, land, evict };
}

// Session stores heard by nothing: no file is watched, a text the renderer
// does not hold goes nowhere, and nothing is said or retired.
export const NOT_HEARD: StoreHearing & RendererHearing = {
  watchers: {
    acquire: () => ({
      release: () => {},
      observed: () => {},
      deaf: [],
      ridesStream: false,
    }),
  },
  log: () => {},
  told: () => {},
  reported: () => {},
  handed: () => {},
  lost: () => {},
};
