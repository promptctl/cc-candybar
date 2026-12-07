// [LAW:verifiable-goals] The host lands a renderer's write of a session's
// config layer on the file as it stands, hears the file change under it, and
// hands the renderer every text it does not hold.

import {
  SessionConfigs,
  type SessionConfigStorage,
} from "../../src/daemon/session-configs";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { StoreStanding } from "../../src/daemon/foundations/stored-file";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");
const NORD = `{\n  globals: {\n    palette: "nord",\n  },\n}\n`;
const NORD_PADDED = `{\n  globals: {\n    palette: "nord",\n    padding: 2,\n  },\n}\n`;

// The layers' files as a map, a hand able to edit one or break the disk, the
// one poll that hears each followed file, and everything the host said.
function rig(files: Record<string, string> = {}) {
  const disk = new Map<SessionId, string>(
    Object.entries(files).map(([id, text]) => [sessionIdOf(id), text]),
  );
  const fault: { read?: Error; write?: Error } = {};
  const writes: Array<[SessionId, string | null]> = [];
  const storage: SessionConfigStorage = {
    file: "/state/sessions/*/config.json5",
    watchOf: (session) => ({
      key: session,
      targets: { dirs: [], polled: [] },
      unbound: false,
      unresolved: [],
    }),
    load: () => new Map(disk),
    read: (session) => {
      if (fault.read) throw fault.read;
      return disk.get(session) ?? null;
    },
    write: (session, text) => {
      if (fault.write) throw fault.write;
      writes.push([session, text]);
      if (text === null) disk.delete(session);
      else disk.set(session, text);
    },
    evicted: () => {},
  };
  const polls = new Map<string, () => void>();
  const edited = { kind: "unknown" } as const;
  const handed: Array<[SessionId, string | null]> = [];
  const logged: string[] = [];
  const told: StoreStanding[] = [];
  const configs = new SessionConfigs(
    storage,
    {
      acquire: (key, _targets, heard) => {
        polls.set(key, () => heard(edited));
        return {
          release: () => void polls.delete(key),
          observed: () => {},
          deaf: [],
          ridesStream: false,
        };
      },
    },
    (session, text) => handed.push([session, text]),
    (_level, line) => logged.push(line),
    (standing) => told.push(standing),
  );
  configs.load();
  return {
    configs,
    disk,
    fault,
    writes,
    handed,
    logged,
    told,
    watched: () => polls.size,
    poll: () => [...polls.values()].forEach((heard) => heard()),
  };
}

test("a layer's first write makes its file, and the renderer is handed nothing it already holds", () => {
  const r = rig();
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: NORD,
    was: null,
  });
  expect(r.disk.get(S1)).toBe(NORD);
  expect(r.configs.current()).toEqual({ [S1]: NORD });
  expect(r.handed).toEqual([]);
  // A layer left holding nothing has no file.
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: null,
    was: NORD,
  });
  expect(r.disk.has(S1)).toBe(false);
  expect(r.configs.current()).toEqual({});
});

test("a write lands on the file as it stands, so a hand edit to another setting stays", () => {
  const r = rig({ s1: NORD });
  const edited = `// mine\n{\n  globals: {\n    palette: "nord",\n    endcaps: "round", // by hand\n  },\n}\n`;
  r.disk.set(S1, edited);
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: NORD_PADDED,
    was: NORD,
  });
  const merged = r.disk.get(S1)!;
  expect(merged).toContain(`endcaps: "round", // by hand`);
  expect(merged).toContain("padding: 2");
  expect(merged.startsWith("// mine\n")).toBe(true);
  // The renderer holds the text it wrote, which is not the file's.
  expect(r.handed).toEqual([[S1, merged]]);
  expect(r.configs.current()).toEqual({ [S1]: merged });
});

test("a setting the bar moved after the file did is the bar's: the later act is the one kept", () => {
  const r = rig({ s1: NORD });
  r.disk.set(S1, NORD.replace("nord", "dracula"));
  const gruvbox = NORD.replace("nord", "gruvbox");
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: gruvbox,
    was: NORD,
  });
  expect(r.disk.get(S1)).toBe(gruvbox);
  // The file is the text the renderer wrote, so it is handed nothing.
  expect(r.handed).toEqual([]);
  expect(r.logged).toEqual([]);
});

test("a file no setting can be written into is left as it is, and the renderer is handed it to say so", () => {
  const r = rig({ s1: NORD });
  r.disk.set(S1, "{ globals: ");
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: NORD_PADDED,
    was: NORD,
  });
  expect(r.disk.get(S1)).toBe("{ globals: ");
  expect(r.writes).toEqual([]);
  expect(r.handed).toEqual([[S1, "{ globals: "]]);
});

test("a layer the renderer dropped, its file already gone, writes nothing", () => {
  const r = rig();
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: null,
    was: NORD,
  });
  expect(r.writes).toEqual([]);
  expect(r.handed).toEqual([]);
});

test("a followed session's file is polled: a hand edit reaches its renderer once, and no other's", () => {
  const r = rig({ s1: NORD });
  r.configs.follow(S1);
  r.configs.follow(S1);
  r.configs.follow(S2);
  expect(r.watched()).toBe(2);
  r.poll();
  expect(r.handed).toEqual([]);
  r.disk.set(S1, NORD_PADDED);
  r.poll();
  r.poll();
  expect(r.handed).toEqual([[S1, NORD_PADDED]]);
  // The file removed is a layer that is gone.
  r.disk.delete(S1);
  r.poll();
  expect(r.handed.at(-1)).toEqual([S1, null]);
  r.configs.unfollow(S1);
  expect(r.watched()).toBe(1);
});

test("a file written while nothing watched is handed in as the session is first followed", () => {
  const r = rig();
  r.disk.set(S2, NORD);
  r.configs.follow(S2);
  expect(r.handed).toEqual([[S2, NORD]]);
});

test("a file that cannot be read or written stands on the bar until the disk answers", () => {
  const r = rig({ s1: NORD });
  r.configs.follow(S1);
  const refused = new Error("EACCES: permission denied");
  r.fault.read = refused;
  r.poll();
  expect(r.told).toEqual([
    {
      store: "Session config",
      file: "/state/sessions/*/config.json5",
      behind: refused,
    },
  ]);
  expect(r.handed).toEqual([]);
  delete r.fault.read;
  const full = new Error("ENOSPC: no space left");
  r.fault.write = full;
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: NORD_PADDED,
    was: NORD,
  });
  expect(r.told.at(-1)).toMatchObject({ behind: full });
  // What the renderer wrote is not held as the file's: it reads as the file does.
  expect(r.configs.current()).toEqual({ [S1]: NORD });
  delete r.fault.write;
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: NORD_PADDED,
    was: NORD,
  });
  expect(r.told.at(-1)).toMatchObject({ behind: null });
  expect(r.disk.get(S1)).toBe(NORD_PADDED);
});

test("after the close a write is held for the next boot, reaches no file, and nothing is polled", () => {
  const r = rig({ s1: NORD });
  r.configs.follow(S1);
  r.configs.close();
  expect(r.watched()).toBe(0);
  r.configs.put({
    kind: "put",
    store: "session-config",
    key: S1,
    value: NORD_PADDED,
    was: NORD,
  });
  expect(r.disk.get(S1)).toBe(NORD);
  expect(r.configs.current()).toEqual({ [S1]: NORD_PADDED });
  r.configs.follow(S2);
  expect(r.watched()).toBe(0);
});
