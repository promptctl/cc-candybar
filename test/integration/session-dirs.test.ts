// [LAW:verifiable-goals] A session's state is the files in its own directory:
// none until a store has something to write, and at most a bound of them,
// the one made longest ago removed whole. Nothing else removes one.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SessionDirs,
  type Planned,
  type SessionDisk,
} from "../../src/daemon/session-dirs";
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
// A write of each session's value (null drops it), decided now, as a storage
// decides each put.
const planned = <V>(
  disk: SessionDisk<V>,
  puts: ReadonlyMap<SessionId, V | null>,
): ReadonlyMap<SessionId, Planned<V>> =>
  new Map(
    [...puts].flatMap(([session, value]) => {
      const plan = disk.plan(session, value);
      return plan === null ? [] : [[session, plan] as const];
    }),
  );
// That write carried out at once, or on the thread pool.
const now = <V>(disk: SessionDisk<V>, puts: ReadonlyMap<SessionId, V | null>) =>
  disk.writeNow(planned(disk, puts));
const behind = <V>(
  disk: SessionDisk<V>,
  puts: ReadonlyMap<SessionId, V | null>,
) => disk.write(planned(disk, puts));
// What a store's files read as: its sessions oldest first, and what it dropped.
const read = <V>(disk: SessionDisk<V>) => {
  const { sessions, found } = disk.observe();
  if (found.kind === "refused") throw new Error(found.reason);
  return { sessions, dropped: found.kind === "read" ? found.dropped : [] };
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
  now(state, new Map([[S("s1"), null]]));
  expect(listed()).toEqual(["s1"]);
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([]);
});

test("a drop of a session never held makes no directory", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  now(state, new Map([[S("s1"), null]]));
  expect(fs.existsSync(sessions)).toBe(false);
  expect(dirs.holds(S("s1"))).toBe(false);
});

test("a store that leaves a session removes its own file and nothing else", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  const configs = sessionConfigFiles(dirs);
  now(state, new Map([[S("s1"), pick("a")]]));
  configs.write(S("s1"), "{ globals: {} }\n");
  now(state, new Map([[S("s1"), null]]));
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
  const configs = sessionConfigFiles(dirs);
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
  now(state, new Map([[S("s1"), null]]));
  expect(fs.readdirSync(dir)).toEqual([
    expect.stringMatching(/^state\.json\.unread-/),
  ]);
  expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!), "utf8")).toBe(
    "{ not json",
  );
});

test("one session's read finds its value, or names a file that did not read, reads it as none, and sets it aside before that session's next write", () => {
  const dir = path.join(sessions, "bad");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SESSION_FILES.state), "{ not json");
  const { dirs, logged } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  now(state, new Map([[S("good"), pick("a")]]));

  expect(state.read(S("good"))).toEqual({ value: pick("a"), dropped: [] });
  expect(state.read(S("none"))).toEqual({ value: null, dropped: [] });
  expect(state.read(S("bad"))).toEqual({
    value: null,
    dropped: [
      {
        session: "bad",
        part: null,
        why: expect.stringMatching(/^state\.json is not JSON/),
      },
    ],
  });
  expect(logged).toEqual([]);

  now(state, new Map([[S("bad"), pick("b")]]));
  expect(logged).toEqual([expect.stringMatching(/did not read; kept as/)]);
  expect(state.read(S("bad"))).toEqual({ value: pick("b"), dropped: [] });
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
// that failed is no one file that did not read, so the load is refused and
// nothing moves.
test("a root that could not be listed is refused whole, and nothing in it moves", () => {
  const { dirs } = dirsOf();
  const state = dirs.file(SESSION_STATE_FILE);
  now(state, new Map([[S("s1"), pick("a")]]));
  jest.spyOn(fs, "readdirSync").mockImplementationOnce(() => {
    throw Object.assign(new Error("EMFILE: scandir"), { code: "EMFILE" });
  });
  expect(dirs.file(SESSION_STATE_FILE).observe()).toEqual({
    sessions: new Map(),
    found: {
      kind: "refused",
      reason: `${sessions} could not be listed: EMFILE: scandir`,
    },
  });
  expect(listed()).toEqual(["s1"]);
  expect(fs.readdirSync(root)).toEqual(["sessions"]);
});

// [LAW:nothing-unseen] A root that holds only directories no session id
// names was still read: what it dropped is said, and none is a session.
test("a root whose every directory is refused says what it dropped", () => {
  const { dirs } = dirsOf();
  fs.mkdirSync(path.join(sessions, "__proto__"), { recursive: true });
  expect(dirs.file(SESSION_STATE_FILE).observe()).toEqual({
    sessions: new Map(),
    found: {
      kind: "read",
      dropped: [
        {
          session: "__proto__",
          part: null,
          why: 'session id is "__proto__", which is never a session id',
        },
      ],
    },
  });
});

// A root with no directory in it holds nothing, as one not made yet does.
test("a root with no directory, or none at all, is absent", () => {
  const { dirs } = dirsOf();
  const absent = { sessions: new Map(), found: { kind: "absent" } };
  expect(dirs.file(SESSION_STATE_FILE).observe()).toEqual(absent);
  fs.mkdirSync(sessions);
  fs.writeFileSync(path.join(sessions, "stray"), "");
  expect(dirs.file(SESSION_STATE_FILE).observe()).toEqual(absent);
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
  const state = dirs.file(SESSION_STATE_FILE, publish);
  await behind(state, new Map([[S("s1"), pick("a")]]));
  expect(listed()).toEqual(["other"]);
  expect(dirs.holds(S("s1"))).toBe(false);
  expect(logged).toEqual([expect.stringMatching(/removed past the bound/)]);
});

// [LAW:one-source-of-truth] A session handed while its write waits out the
// debounce is handed what it was written, not what its file still holds.
test("a read inside the debounce answers the write on its way, ahead of the file", async () => {
  const { dirs } = dirsOf();
  const file = new SessionFile(
    SESSION_STATE_FILE.name,
    dirs.file(SESSION_STATE_FILE),
    systemTimekeeper,
    60_000,
  );
  file.put(S("s1"), pick("a"));
  await file.flush();
  file.put(S("s1"), pick("b"));
  expect(file.read(S("s1")).value).toEqual(pick("b"));
  file.put(S("s1"), null);
  expect(file.read(S("s1")).value).toBeNull();
  // The file itself still holds the last write that landed.
  expect(dirs.file(SESSION_STATE_FILE).read(S("s1")).value).toEqual(pick("a"));
  await file.flush();
  expect(file.read(S("s1")).value).toBeNull();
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
  file.put(S("s1"), pick("a"));
  await file.flush();
  expect(listed()).toEqual(["s1"]);
  file.put(S("s1"), pick("b"));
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
  const state = dirs.file(SESSION_STATE_FILE, publish);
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
  const planned = new Map([[S("s1"), state.plan(S("s1"), pick("old"))!]]);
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
    dirs.file(HISTORY_FILE, publish),
    () => {},
  );
  history.put(S("s1"), { past: [], future: [] });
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
  const state = dirs.file(SESSION_STATE_FILE, publish);
  await behind(state, new Map([[S("s1"), pick("a")]]));
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([]);
  // The same value, written for the session as it is held now, is written.
  now(dirs.file(SESSION_STATE_FILE), new Map([[S("s1"), pick("a")]]));
  expect(fs.readdirSync(path.join(sessions, "s1"))).toEqual([
    SESSION_FILES.state,
  ]);
});
