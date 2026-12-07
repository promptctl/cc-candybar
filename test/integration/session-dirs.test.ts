// [LAW:verifiable-goals] A session's state is the files in its own directory:
// none until a store has something to write, gone when no store holds a file
// there, and at most a bound of them, the one idle longest removed whole.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionDirs, type SessionDisk } from "../../src/daemon/session-dirs";
import { sessionConfigFiles } from "../../src/daemon/session-configs";
import { SESSION_STATE_FILE } from "../../src/daemon/session-state-file";
import { HISTORY_FILE } from "../../src/daemon/history-file";
import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { picksOf } from "../helpers/stored-state";

let root: string;
let sessions: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-dirs-")));
  sessions = path.join(root, "sessions");
});
afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

// A clock a case moves, so each write is later than the last.
const clockAt = (start: number) => {
  let now = start;
  return { now: () => now, tick: () => (now += 1000) };
};
const dirsOf = (bound?: number, logged: string[] = []) => {
  const clock = clockAt(1_700_000_000_000);
  const dirs = new SessionDirs(
    sessions,
    clock,
    (_level, line) => logged.push(line),
    bound,
  );
  return { dirs, clock, logged };
};
const listed = (): string[] =>
  fs.existsSync(sessions) ? fs.readdirSync(sessions).sort() : [];
const pick = (value: string) => picksOf({ t: value });
const S = (name: string) => sessionIdOf(name);
// What a store's files read as: its sessions oldest first, and what it dropped.
const read = <V>(disk: SessionDisk<V>) => {
  const { result } = disk.observe();
  if (result.kind !== "ok") throw new Error(`the store did not read`);
  return result.value;
};

test("no directory is made until a store has something to write, and one holding no store's file goes", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  expect(read(state).sessions.size).toBe(0);
  state.writeNow(new Map());
  expect(fs.existsSync(sessions)).toBe(false);

  state.writeNow(new Map([[S("s1"), pick("a")]]));
  expect(listed()).toEqual(["s1"]);
  expect(fs.statSync(path.join(sessions, "s1")).mode & 0o777).toBe(0o700);

  // Its last file removed: the directory is no session's.
  state.writeNow(new Map());
  expect(listed()).toEqual([]);
});

test("a directory another store still holds a file in stays when one store leaves it", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  const configs = sessionConfigFiles(dirs, () => {});
  state.writeNow(new Map([[S("s1"), pick("a")]]));
  configs.write(S("s1"), "{ globals: {} }\n");
  state.writeNow(new Map());
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([
    SESSION_FILES.config,
  ]);
  configs.write(S("s1"), null);
  expect(listed()).toEqual([]);
});

test("past the bound the directory idle longest is removed whole, and every store hears which", () => {
  const { dirs, clock, logged } = dirsOf(2);
  const state = dirs.file(SESSION_STATE_FILE);
  const configs = sessionConfigFiles(dirs, () => {});
  const gone: string[] = [];
  dirs.evicted((session) => gone.push(session));

  state.writeNow(new Map([[S("a"), pick("1")]]));
  clock.tick();
  configs.write(S("a"), "{ globals: {} }\n");
  clock.tick();
  state.writeNow(
    new Map([
      [S("a"), pick("1")],
      [S("b"), pick("2")],
    ]),
  );
  clock.tick();
  // A third session's first file, from another store.
  configs.write(S("c"), "{ globals: {} }\n");

  // `a` was written longest ago: its settings go with its other state.
  expect(listed()).toEqual(["b", "c"]);
  expect(gone).toEqual(["a"]);
  expect(logged).toEqual([
    `session directory removed past the bound of 2: ${path.join(sessions, "a")}`,
  ]);
});

test("a later boot counts the directories it finds, by their files' times", () => {
  for (const [name, at] of [
    ["old", 1_000],
    ["mid", 2_000],
    ["new", 3_000],
  ] as const) {
    const file = path.join(sessions, name, SESSION_FILES.state);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ t: name }));
    fs.utimesSync(file, at, at);
  }
  const { dirs } = dirsOf(2);
  const state = dirs.file(SESSION_STATE_FILE);
  expect([...read(state).sessions.keys()]).toEqual(["old", "mid", "new"]);
  dirs.enforce();
  expect(listed()).toEqual(["mid", "new"]);
});

test("the single file that held every session is read once, and set aside when its sessions have files of their own", () => {
  const former = path.join(root, "session-state.json");
  fs.writeFileSync(former, JSON.stringify({ s1: { t: "a" }, s2: { t: "b" } }));
  const first = dirsOf().dirs.file(SESSION_STATE_FILE, former);
  const loaded = read(first);
  expect(Object.fromEntries(loaded.sessions)).toEqual({
    s1: { t: "a" },
    s2: { t: "b" },
  });
  // Nothing written yet: the single file is still the store.
  expect(fs.existsSync(former)).toBe(true);
  first.writeNow(loaded.sessions);
  expect(listed()).toEqual(["s1", "s2"]);
  expect(fs.existsSync(former)).toBe(false);
  expect(
    fs.readdirSync(root).filter((f) => f.startsWith("session-state.json.")),
  ).toEqual([expect.stringMatching(/^session-state\.json\.migrated-/)]);

  // A file of that name written later (a build before the directories, run
  // over them) adds the sessions no directory holds, beneath the ones that do.
  fs.writeFileSync(
    former,
    JSON.stringify({ s9: { t: "z" }, s1: { t: "stale" } }),
  );
  const again = read(dirsOf().dirs.file(SESSION_STATE_FILE, former));
  expect(Object.fromEntries(again.sessions)).toEqual({
    s9: { t: "z" },
    s1: { t: "a" },
    s2: { t: "b" },
  });
  expect([...again.sessions.keys()][0]).toBe("s9");
});

test("a first write that lands only some of the single file's sessions leaves the rest to the next boot, and the log says each step", () => {
  const former = path.join(root, "session-state.json");
  fs.writeFileSync(former, JSON.stringify({ s1: { t: "a" }, s2: { t: "b" } }));
  const publish = {
    behind: async () => {},
    now: (file: string, body: string) => {
      if (file.includes(`${path.sep}s2${path.sep}`))
        throw Object.assign(new Error("ENOSPC: write"), { code: "ENOSPC" });
      fs.writeFileSync(file, body);
    },
  };
  const first = dirsOf();
  const state = first.dirs.file(SESSION_STATE_FILE, former, publish);
  expect(() => state.writeNow(read(state).sessions)).toThrow("ENOSPC: write");
  expect(listed()).toEqual(["s1"]);
  // The write failed, so the single file is still there to be read.
  expect(fs.existsSync(former)).toBe(true);
  expect(first.logged).toEqual([
    expect.stringMatching(/session-state\.json holds 2 sessions with no file/),
  ]);

  const next = dirsOf();
  const again = next.dirs.file(SESSION_STATE_FILE, former);
  const loaded = read(again);
  expect(Object.fromEntries(loaded.sessions)).toEqual({
    s2: { t: "b" },
    s1: { t: "a" },
  });
  again.writeNow(loaded.sessions);
  expect(listed()).toEqual(["s1", "s2"]);
  expect(fs.existsSync(former)).toBe(false);
  expect(next.logged).toEqual([
    expect.stringMatching(/session-state\.json holds 1 sessions with no file/),
    expect.stringMatching(
      /every session of .*session-state\.json has its own file/,
    ),
  ]);
});

test("a directory left holding a file set aside as unread stays, with the bytes the log said were kept", () => {
  const dir = path.join(sessions, "s1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SESSION_FILES.state), "{ not json");
  const { dirs, logged } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  read(state);
  state.writeNow(new Map([[S("s1"), pick("a")]]));
  expect(logged).toEqual([expect.stringMatching(/did not read; kept as/)]);
  // The session's own file leaves: what was set aside is all that is left.
  state.writeNow(new Map());
  expect(fs.readdirSync(dir)).toEqual([
    expect.stringMatching(/^state\.json\.unread-/),
  ]);
  expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!), "utf8")).toBe(
    "{ not json",
  );
});

test("a session heard is the newest at once, so the bound takes another", () => {
  const { dirs, clock } = dirsOf(2);
  const state = dirs.file(SESSION_STATE_FILE);
  const held = new Map([[S("old"), pick("a")]]);
  state.writeNow(held);
  clock.tick();
  held.set(S("mid"), pick("b"));
  state.writeNow(held);
  // A request of the oldest, which no store's order has written yet.
  state.heard(S("old"));
  clock.tick();
  dirs.wrote(S("new"));
  expect(fs.existsSync(path.join(sessions, "old"))).toBe(true);
  expect(fs.existsSync(path.join(sessions, "mid"))).toBe(false);
});

test("a session's file someone linked elsewhere is written where it points, and stays a link", () => {
  const dir = path.join(sessions, "s1");
  const target = path.join(root, "elsewhere.json");
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(target, path.join(dir, SESSION_FILES.state));
  const state = dirsOf().dirs.file(SESSION_STATE_FILE);
  read(state);
  state.writeNow(new Map([[S("s1"), pick("a")]]));
  expect(
    fs.lstatSync(path.join(dir, SESSION_FILES.state)).isSymbolicLink(),
  ).toBe(true);
  expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ t: "a" });
  expect(fs.statSync(target).mode & 0o777).toBe(0o600);
});

test("a file that did not read and could not be set aside is still owed, so no later write lands over it", () => {
  const file = path.join(sessions, "s1", SESSION_FILES.history);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ not json");
  const { dirs } = dirsOf();
  const history = dirs.file(HISTORY_FILE);
  expect(read(history).dropped).toEqual([
    expect.objectContaining({ session: "s1" }),
  ]);
  const step = new Map([[S("s1"), { past: [], future: [] }]]);

  const rename = fs.renameSync;
  const refused = jest.spyOn(fs, "renameSync").mockImplementationOnce(() => {
    throw Object.assign(new Error("EACCES: rename"), { code: "EACCES" });
  });
  expect(() => history.writeNow(step)).toThrow("EACCES: rename");
  expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
  refused.mockImplementation(rename);

  history.writeNow(step);
  const [aside] = fs
    .readdirSync(path.dirname(file))
    .filter((f) => f.startsWith(`${SESSION_FILES.history}.unread-`));
  expect(fs.readFileSync(path.join(path.dirname(file), aside!), "utf8")).toBe(
    "{ not json",
  );
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
    past: [],
    future: [],
  });
});
