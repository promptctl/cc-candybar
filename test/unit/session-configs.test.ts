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
    fileOf: (session) => `/state/sessions/${session}/config.json5`,
    watchOf: (session) => ({
      key: session,
      targets: { dirs: [], polled: [] },
      unbound: false,
      unresolved: [],
    }),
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
  r.configs.take({
    kind: "put",
    store: "session-config",
    key: S1,
    value: NORD,
    was: null,
  });
  expect(r.disk.get(S1)).toBe(NORD);
  expect(r.handed).toEqual([]);
  // A layer left holding nothing has no file.
  r.configs.take({
    kind: "put",
    store: "session-config",
    key: S1,
    value: null,
    was: NORD,
  });
  expect(r.disk.has(S1)).toBe(false);
});

test("a write lands on the file as it stands, so a hand edit to another setting stays", () => {
  const r = rig({ s1: NORD });
  const edited = `// mine\n{\n  globals: {\n    palette: "nord",\n    endcaps: "round", // by hand\n  },\n}\n`;
  r.disk.set(S1, edited);
  r.configs.take({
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
});

test("a setting the bar moved after the file did is the bar's: the later act is the one kept", () => {
  const r = rig({ s1: NORD });
  r.disk.set(S1, NORD.replace("nord", "dracula"));
  const gruvbox = NORD.replace("nord", "gruvbox");
  r.configs.take({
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
  r.configs.take({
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
  r.configs.take({
    kind: "put",
    store: "session-config",
    key: S1,
    value: null,
    was: NORD,
  });
  expect(r.writes).toEqual([]);
  expect(r.handed).toEqual([]);
});

test("a handed session's file is polled: a hand edit reaches its renderer once, and no other's", () => {
  const r = rig({ s1: NORD });
  expect(r.configs.handed(S1)).toBe(NORD);
  expect(r.configs.handed(S2)).toBe(null);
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
  r.configs.released(S1);
  expect(r.watched()).toBe(1);
});

test("a session is handed its file as it stands, whatever was written while no renderer held it", () => {
  const r = rig({ s1: NORD });
  expect(r.configs.handed(S1)).toBe(NORD);
  r.configs.released(S1);
  r.disk.set(S1, NORD_PADDED);
  expect(r.configs.handed(S1)).toBe(NORD_PADDED);
  // The text comes with the hand-off, so no input is owed for it.
  expect(r.handed).toEqual([]);
});

test("a session whose file cannot be read is handed none, and the file stands on the bar", () => {
  const r = rig({ s1: NORD });
  const refused = new Error("EACCES: permission denied");
  r.fault.read = refused;
  expect(r.configs.handed(S1)).toBe(null);
  expect(r.told).toEqual([
    {
      store: "Session config",
      file: "/state/sessions/s1/config.json5",
      behind: refused,
    },
  ]);
});

// [LAW:one-type-per-behavior] A layer reads as every session store's does,
// so one copy and one standing cover all of them.
test("a layer reads as its text, as none, or as a file that could not be read, which stands on the bar", () => {
  const r = rig({ s1: NORD });
  expect(r.configs.read(S1)).toEqual({ value: NORD, dropped: [] });
  expect(r.configs.read(S2)).toEqual({ value: null, dropped: [] });
  const refused = new Error("EACCES: permission denied");
  r.fault.read = refused;
  expect(r.configs.read(S1)).toEqual({
    value: null,
    dropped: [{ session: S1, part: null, why: refused.message }],
  });
  expect(r.told).toEqual([
    {
      store: "Session config",
      file: "/state/sessions/s1/config.json5",
      behind: refused,
    },
  ]);
});

// [LAW:no-silent-failure] A layer written whole that its file refuses stands
// on the bar by that file, as a write it refuses always does.
test("a layer written whole lands on its file, and a file that refuses stands on the bar by its own name", () => {
  const r = rig();
  r.configs.put(S1, NORD);
  expect(r.disk.get(S1)).toBe(NORD);
  const full = new Error("ENOSPC: no space left");
  r.fault.write = full;
  r.configs.put(S2, NORD);
  expect(r.disk.has(S2)).toBe(false);
  expect(r.told).toEqual([
    {
      store: "Session config",
      file: "/state/sessions/s2/config.json5",
      behind: full,
    },
  ]);
});

// [LAW:no-silent-failure] A session's file that refused stands by its own
// name until that file answers.
test("a file that cannot be read stands on the bar, by its own name, until it reads", () => {
  const r = rig({ s1: NORD });
  r.configs.handed(S1);
  const refused = new Error("EACCES: permission denied");
  r.fault.read = refused;
  r.poll();
  expect(r.told).toEqual([
    {
      store: "Session config",
      file: "/state/sessions/s1/config.json5",
      behind: refused,
    },
  ]);
  expect(r.handed).toEqual([]);
  delete r.fault.read;
  r.poll();
  expect(r.told.at(-1)).toEqual({
    store: "Session config",
    file: "/state/sessions/s1/config.json5",
    behind: null,
  });
});

// [LAW:one-source-of-truth] The renderer drew its text before the host landed
// it. A write the file refused is answered with the text it was written from,
// so the bar shows what the file holds and never a setting no file does.
test("a write the file refuses hands the renderer back what the file holds, and stands until that file answers", () => {
  const r = rig({ s1: NORD, s2: NORD });
  const put = (key: SessionId, value: string, was: string) =>
    r.configs.take({ kind: "put", store: "session-config", key, value, was });
  const full = new Error("ENOSPC: no space left");
  r.fault.write = full;
  put(S1, NORD_PADDED, NORD);
  expect(r.handed).toEqual([[S1, NORD]]);
  expect(r.told).toEqual([
    {
      store: "Session config",
      file: "/state/sessions/s1/config.json5",
      behind: full,
    },
  ]);
  // Another session's write landing says nothing of this one's file.
  delete r.fault.write;
  put(S2, NORD_PADDED, NORD);
  expect(r.told).toHaveLength(1);
  // The renderer, handed back the file's text, writes from it: this lands.
  put(S1, NORD_PADDED, NORD);
  expect(r.told.at(-1)).toMatchObject({
    file: "/state/sessions/s1/config.json5",
    behind: null,
  });
  expect(r.disk.get(S1)).toBe(NORD_PADDED);
});

// Whether a write is taken after the close is the ledger's to say
// (profile-stores.test.ts); what the close ends here is the hearing.
test("after the close nothing is polled, and a session handed after it is heard by nothing", () => {
  const r = rig({ s1: NORD });
  r.configs.handed(S1);
  r.configs.close();
  expect(r.watched()).toBe(0);
  r.configs.handed(S2);
  expect(r.watched()).toBe(0);
});
