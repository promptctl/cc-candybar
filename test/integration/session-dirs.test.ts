// [LAW:verifiable-goals] A session's state is the files in its own directory:
// none until a store has something to write, and at most a bound of them,
// the one made longest ago removed whole. Nothing else removes one.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionDirs, type SessionDisk } from "../../src/daemon/session-dirs";
import { sessionConfigFiles } from "../../src/daemon/session-configs";
import {
  SESSION_STATE_FILE,
  SessionFile,
  sessionFileAtOnce,
} from "../../src/daemon/session-state-file";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { HISTORY_FILE } from "../../src/daemon/history-file";
import { SESSION_FILES } from "../../src/daemon/foundations/session-files";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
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
// Another session comes to be held, with its directory on the disk.
const arrive = (dirs: SessionDirs, session: SessionId): void => {
  const holding = dirs.hold([session]).get(session);
  if (holding !== undefined) dirs.make(session, holding);
};
// A write of the sessions as they stand, decided and carried out at once, or
// on the thread pool.
const now = <V>(disk: SessionDisk<V>, held: ReadonlyMap<SessionId, V>) =>
  disk.writeNow(disk.plan(held));
const behind = <V>(disk: SessionDisk<V>, held: ReadonlyMap<SessionId, V>) =>
  disk.write(disk.plan(held));
// What a store's files read as: its sessions oldest first, and what it dropped.
const read = <V>(disk: SessionDisk<V>) => {
  const { result } = disk.observe();
  if (result.kind !== "ok") throw new Error(`the store did not read`);
  return result.value;
};

test("no directory is made until a store has something to write, and only the bound removes one", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  expect(read(state).sessions.size).toBe(0);
  now(state, new Map());
  expect(fs.existsSync(sessions)).toBe(false);

  now(state, new Map([[S("s1"), pick("a")]]));
  expect(listed()).toEqual(["s1"]);
  expect(fs.statSync(path.join(sessions, "s1")).mode & 0o777).toBe(0o700);

  // Its last file removed: the directory is still the session's.
  now(state, new Map());
  expect(listed()).toEqual(["s1"]);
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([]);
});

test("a store that leaves a session removes its own file and nothing else", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  const configs = sessionConfigFiles(dirs, () => {});
  now(state, new Map([[S("s1"), pick("a")]]));
  configs.write(S("s1"), "{ globals: {} }\n");
  now(state, new Map());
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([
    SESSION_FILES.config,
  ]);
  configs.write(S("s1"), null);
  expect(listed()).toEqual(["s1"]);
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([]);
});

test("past the bound the directory made longest ago is removed whole, and every store hears which", () => {
  const { dirs, clock, logged } = dirsOf(2);
  const state = dirs.file(SESSION_STATE_FILE);
  const configs = sessionConfigFiles(dirs, () => {});
  const gone: string[] = [];
  dirs.evicted((session) => gone.push(session));

  now(state, new Map([[S("a"), pick("1")]]));
  clock.tick();
  configs.write(S("a"), "{ globals: {} }\n");
  clock.tick();
  now(
    state,
    new Map([
      [S("a"), pick("1")],
      [S("b"), pick("2")],
    ]),
  );
  clock.tick();
  // A third session's first file, from another store.
  configs.write(S("c"), "{ globals: {} }\n");

  // `a` was made longest ago, though written to since `b` was made: its
  // settings go with its other state.
  expect(listed()).toEqual(["b", "c"]);
  expect(gone).toEqual(["a"]);
  expect(logged).toEqual([
    `session directory removed past the bound of 2: ${path.join(sessions, "a")}`,
  ]);
});

test("a later boot counts the directories it finds, by when each was made", () => {
  // Made in this order, and written in the other.
  for (const [name, at] of [
    ["first", 3_000],
    ["second", 2_000],
    ["third", 1_000],
  ] as const) {
    const file = path.join(sessions, name, SESSION_FILES.state);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ t: name }));
    fs.utimesSync(file, at, at);
  }
  const { dirs } = dirsOf(2);
  const state = dirs.file(SESSION_STATE_FILE);
  expect([...read(state).sessions.keys()].sort()).toEqual([
    "first",
    "second",
    "third",
  ]);
  dirs.enforce();
  expect(listed()).toEqual(["second", "third"]);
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
  now(first, loaded.sessions);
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
  expect(() => now(state, read(state).sessions)).toThrow("ENOSPC: write");
  expect(fs.readdirSync(path.join(sessions, "s2"))).toEqual([]);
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
  now(again, loaded.sessions);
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
  now(state, new Map([[S("s1"), pick("a")]]));
  expect(logged).toEqual([expect.stringMatching(/did not read; kept as/)]);
  // The session's own file leaves: what was set aside is all that is left.
  now(state, new Map());
  expect(fs.readdirSync(dir)).toEqual([
    expect.stringMatching(/^state\.json\.unread-/),
  ]);
  expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!), "utf8")).toBe(
    "{ not json",
  );
});

test("a session's file someone linked elsewhere is written where it points, and stays a link", () => {
  const dir = path.join(sessions, "s1");
  const target = path.join(root, "elsewhere.json");
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(target, path.join(dir, SESSION_FILES.state));
  const state = dirsOf().dirs.file(SESSION_STATE_FILE);
  read(state);
  now(state, new Map([[S("s1"), pick("a")]]));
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
  const step = new Map([
    [S("s1"), { past: [], future: [] }],
    [S("s2"), { past: [], future: [] }],
  ]);

  const rename = fs.renameSync;
  const refused = jest.spyOn(fs, "renameSync").mockImplementationOnce(() => {
    throw Object.assign(new Error("EACCES: rename"), { code: "EACCES" });
  });
  expect(() => now(history, step)).toThrow("EACCES: rename");
  expect(fs.readFileSync(file, "utf8")).toBe("{ not json");
  // The debt is that session's alone: another's write landed beside it.
  expect(fs.existsSync(path.join(sessions, "s2", SESSION_FILES.history))).toBe(
    true,
  );
  refused.mockImplementation(rename);

  now(history, step);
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

// [LAW:single-enforcer] One remover, and one way in: what the bound could not
// remove is still held and counted, and nobody is told it went.
test("a directory the bound could not remove is still the session's, and the log says the root is over", () => {
  const { dirs, clock, logged } = dirsOf(1);
  const state = dirs.file(SESSION_STATE_FILE);
  const gone: string[] = [];
  dirs.evicted((session) => gone.push(session));
  const held = new Map([[S("old"), pick("a")]]);
  now(state, held);
  clock.tick();

  const rm = fs.rmSync;
  const stuck = jest
    .spyOn(fs, "rmSync")
    .mockImplementation((target, options) => {
      if (String(target).endsWith(`${path.sep}old`))
        throw Object.assign(new Error("EACCES: rm"), { code: "EACCES" });
      rm(target, options);
    });
  held.set(S("new"), pick("b"));
  now(state, held);
  expect(gone).toEqual([]);
  expect(listed()).toEqual(["new", "old"]);
  expect(dirs.holds(S("old"))).toBe(true);
  const said = [
    expect.stringMatching(
      /could not be removed, so .*sessions holds more than its bound of 1: .*old: EACCES: rm/,
    ),
  ];
  expect(logged).toEqual(said);

  // No other session goes for the room it takes: the bound holds among the
  // rest, and what was said once is not said again.
  dirs.enforce();
  expect(gone).toEqual([]);
  expect(logged).toEqual(said);
  clock.tick();
  held.set(S("newer"), pick("c"));
  now(state, held);
  expect(gone).toEqual(["new"]);
  expect(listed()).toEqual(["newer", "old"]);

  // It is tried again whenever the bound is held, and goes once it can.
  stuck.mockRestore();
  dirs.enforce();
  expect(gone).toEqual(["new", "old"]);
  expect(listed()).toEqual(["newer"]);
});

// [LAW:types-are-the-program] The root is every session's files. A listing
// that failed is no one file that did not read, so nothing moves it.
test("a root that could not be listed is never set aside, and the store refuses to save over it", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  now(state, new Map([[S("s1"), pick("a")]]));
  jest.spyOn(fs, "readdirSync").mockImplementationOnce(() => {
    throw Object.assign(new Error("EMFILE: scandir"), { code: "EMFILE" });
  });
  const { result } = dirs.file(SESSION_STATE_FILE).observe();
  if (result.kind !== "failed") throw new Error("the listing read");
  expect(result.file).toBe(sessions);
  expect(() => state.setAside(result.file)).toThrow(
    "it holds every session's files, so it is left as it is",
  );
  expect(listed()).toEqual(["s1"]);
  expect(fs.readdirSync(root)).toEqual(["sessions"]);
});

test("a single file that did not read, beside directories that did, is set aside at the load and said", () => {
  const former = path.join(root, "session-state.json");
  const first = dirsOf().dirs.file(SESSION_STATE_FILE);
  now(first, new Map([[S("s1"), pick("a")]]));
  fs.writeFileSync(former, "{ not json");

  const { dirs, logged } = dirsOf();
  const loaded = read(dirs.file(SESSION_STATE_FILE, former));
  expect(Object.fromEntries(loaded.sessions)).toEqual({ s1: { t: "a" } });
  expect(logged).toEqual([
    expect.stringMatching(
      /session-state\.json did not read \(.+\), so the sessions it holds with no file of their own in .* are not carried; kept as .*\.unread-/,
    ),
  ]);
  const [aside] = fs
    .readdirSync(root)
    .filter((f) => f.startsWith("session-state.json.unread-"));
  expect(fs.readFileSync(path.join(root, aside!), "utf8")).toBe("{ not json");
  expect(fs.existsSync(former)).toBe(false);
});

// [LAW:no-ambient-temporal-coupling] A write waits on the disk, and the bound
// can take its directory meanwhile. What was on its way went with it: no
// directory comes back outside the count, and the write is no failure.
test("a directory removed while a write to it waited is not made again, and the write did not fail", async () => {
  const { dirs, clock, logged } = dirsOf(1);
  const publish = {
    now: () => {},
    behind: async (file: string) => {
      clock.tick();
      arrive(dirs, S("other"));
      expect(fs.existsSync(path.dirname(file))).toBe(false);
      throw Object.assign(new Error("ENOENT: open"), { code: "ENOENT" });
    },
  };
  const state = dirs.file(SESSION_STATE_FILE, undefined, publish);
  await behind(state, new Map([[S("s1"), pick("a")]]));
  expect(listed()).toEqual(["other"]);
  expect(dirs.holds(S("s1"))).toBe(false);
  expect(logged).toEqual([expect.stringMatching(/removed past the bound/)]);
});

// [LAW:one-source-of-truth] A write waiting out its debounce holds the
// session too: the removal reaches it, so it brings no directory back.
test("a session removed while its write waited out the debounce is not written again", async () => {
  const { dirs, clock } = dirsOf(1);
  const file = new SessionFile(
    SESSION_STATE_FILE.name,
    dirs.file(SESSION_STATE_FILE),
    systemTimekeeper,
    60_000,
  );
  file.save(new Map([[S("s1"), pick("a")]]));
  await file.flush();
  expect(listed()).toEqual(["s1"]);
  file.save(new Map([[S("s1"), pick("b")]]));
  clock.tick();
  arrive(dirs, S("other"));
  await file.flush();
  expect(listed()).toEqual(["other"]);
  expect(dirs.holds(S("s1"))).toBe(false);
});

// [LAW:single-enforcer] A write decided while a session was held writes into
// that holding of it alone, whichever step of it the removal came before.
test("a session removed between two steps of a running write is not written", async () => {
  const { dirs, clock } = dirsOf(2);
  const publish = {
    now: () => {},
    behind: async (file: string, body: string) => {
      fs.writeFileSync(file, body);
      // While the first session's file lands, a third session arrives.
      if (!file.includes(`${path.sep}first${path.sep}`)) return;
      clock.tick();
      arrive(dirs, S("third"));
    },
  };
  const state = dirs.file(SESSION_STATE_FILE, undefined, publish);
  // `second` is made first, so it is the one the bound takes.
  dirs.hold([S("second")]);
  clock.tick();
  await behind(
    state,
    new Map([
      [S("first"), pick("a")],
      [S("second"), pick("b")],
    ]),
  );
  expect(listed()).toEqual(["first", "third"]);
  expect(dirs.holds(S("second"))).toBe(false);
});

// A session held again by a later request is another holding: a write decided
// for the one before it does not land in the new directory.
test("a write decided for a session since removed and held again is not written into the new directory", () => {
  const { dirs, clock } = dirsOf(1);
  const state = dirs.file(SESSION_STATE_FILE);
  const planned = state.plan(new Map([[S("s1"), pick("old")]]));
  clock.tick();
  arrive(dirs, S("other"));
  clock.tick();
  arrive(dirs, S("s1"));
  state.writeNow(planned);
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([]);
});

// [LAW:one-type-per-behavior] The store that writes at once keeps a refused
// write for its next try, and that write is as old as when it was decided.
test("a refused write retried after its session was removed does not make the directory again", async () => {
  const { dirs, clock } = dirsOf(1);
  let refuse = true;
  const publish = {
    behind: async () => {},
    now: (file: string, body: string) => {
      if (refuse)
        throw Object.assign(new Error("ENOSPC: write"), { code: "ENOSPC" });
      fs.writeFileSync(file, body);
    },
  };
  const history = sessionFileAtOnce(
    HISTORY_FILE.name,
    dirs.file(HISTORY_FILE, undefined, publish),
    () => {},
  );
  history.save(new Map([[S("s1"), { past: [], future: [] }]]));
  clock.tick();
  arrive(dirs, S("other"));
  refuse = false;
  await history.flush();
  expect(listed()).toEqual(["other"]);
  expect(dirs.holds(S("s1"))).toBe(false);
});

// The bytes of a write land after the bound took its session and a later
// request made the directory again: they are not kept there, and the store
// does not take them for what the file holds.
test("a write that lands in a directory made since its session was removed is taken back", async () => {
  const { dirs, clock } = dirsOf(1);
  const publish = {
    now: () => {},
    behind: async (file: string, body: string) => {
      clock.tick();
      arrive(dirs, S("other"));
      clock.tick();
      arrive(dirs, S("s1"));
      fs.writeFileSync(file, body);
    },
  };
  const state = dirs.file(SESSION_STATE_FILE, undefined, publish);
  await behind(state, new Map([[S("s1"), pick("a")]]));
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([]);
  // The same value, written for the session as it is held now, is written.
  now(dirs.file(SESSION_STATE_FILE), new Map([[S("s1"), pick("a")]]));
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([
    SESSION_FILES.state,
  ]);
});
