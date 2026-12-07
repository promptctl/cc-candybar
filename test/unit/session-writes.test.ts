import {
  SessionFile,
  SESSION_STATE_FILE,
  type SessionPicks,
} from "../../src/daemon/session-state-file";
import type { SessionDisk } from "../../src/daemon/session-dirs";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import {
  publishByRenameAsync,
  type RenameFiles,
} from "../../src/utils/atomic-write";
import { heldClock } from "../helpers/held-clock";
import { picksOf } from "../helpers/stored-state";

const S1 = sessionIdOf("s1"),
  S2 = sessionIdOf("s2");
// Each session's file, in its own directory.
const fileOf = (session: SessionId): string =>
  `${session}/${SESSION_STATE_FILE.file}`;
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, promise };
};

// The real publisher stages, renames and cleans up on this filesystem. The
// first rename waits until the new snapshot is queued behind the old one.
const setup = () => {
  const clock = heldClock(new Date(0));
  const reached = gate(),
    release = gate();
  const files = new Map<string, string>();
  let renames = 0;
  const disk: RenameFiles = {
    async writeFile(at, body) {
      if (files.has(at)) throw new Error("exclusive write to existing file");
      files.set(at, String(body));
    },
    async chmod(at) {
      if (!files.has(at)) throw new Error("chmod of missing file");
    },
    async rename(from, to) {
      if (++renames === 1) {
        reached.open();
        await release.promise;
      }
      const body = files.get(from);
      if (body === undefined) throw new Error("rename of missing file");
      files.set(to, body);
      files.delete(from);
    },
    async rm(at) {
      files.delete(at);
    },
  };
  // One store's file in every session directory, in memory: each session's
  // value is published by the real rename, every session is tried, and the
  // first error is the write's.
  const dirs: SessionDisk<SessionPicks> = {
    file: `*/${SESSION_STATE_FILE.file}`,
    observe: () => ({
      result: { kind: "ok", value: { sessions: new Map(), dropped: [] } },
      paths: [],
      source: null,
    }),
    setAside: () => {
      throw new Error("nothing here is read");
    },
    evicted: () => {},
    plan: (sessions) => ({ sessions, into: new Map() }),
    async write({ sessions }) {
      const wrote = { written: 0, removed: 0, bytes: 0 };
      let first: unknown = null;
      for (const [session, value] of sessions) {
        const body = JSON.stringify(value);
        try {
          await publishByRenameAsync(
            fileOf(session),
            body,
            0o600,
            undefined,
            disk,
          );
          wrote.written++;
          wrote.bytes += body.length;
        } catch (e) {
          first ??= e;
        }
      }
      if (first !== null) throw first;
      return wrote;
    },
    writeNow: () => {
      throw new Error("this store writes behind");
    },
  };
  const store = new SessionFile(SESSION_STATE_FILE.name, dirs, clock, 10);
  return { store, disk, clock, files, reached, release };
};

// Every file the disk holds, parsed: a staged file left behind would show.
const onDisk = (files: ReadonlyMap<string, string>): Record<string, unknown> =>
  Object.fromEntries([...files].map(([at, body]) => [at, JSON.parse(body)]));

test.each([false, true])(
  "flush behind a held rename preserves newer session values (refused=%s)",
  async (refused) => {
    const { clock, store, disk, files, reached, release } = setup();
    const sessions = new Map([[S1, picksOf({ theme: "old" })]]);
    store.save(sessions);
    clock.advance(10);
    await reached.promise;
    expect([...files.keys()]).toEqual([expect.stringMatching(/\.tmp$/)]);
    sessions.set(S1, picksOf({ theme: "new" }));
    sessions.set(S2, picksOf({ theme: "other" }));
    store.save(sessions);
    const landing = store.flush();
    if (refused)
      jest.spyOn(disk, "rename").mockRejectedValueOnce(new Error("ENOSPC"));
    release.open();
    if (refused) {
      await expect(landing).rejects.toThrow("ENOSPC");
      // The refused session's file is the older write's, whole, and nothing
      // staged is left beside it.
      expect(onDisk(files)).toEqual({
        [fileOf(S1)]: { theme: "old" },
        [fileOf(S2)]: { theme: "other" },
      });
      await store.flush();
    } else {
      await landing;
    }
    expect(onDisk(files)).toEqual({
      [fileOf(S1)]: { theme: "new" },
      [fileOf(S2)]: { theme: "other" },
    });
    expect(clock.pending()).toBe(0);
  },
);
