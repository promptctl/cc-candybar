import { refuseFile } from "../helpers/refuse-file";
import fs, {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
  statSync,
} from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { SessionState } from "../../src/renderer/session-state";
import {
  SESSION_STATE_FILE,
  SessionFile,
  type Loaded,
  type SessionFileKind,
  type SessionFileStorage,
  type SessionPicks,
} from "../../src/daemon/session-state-file";
import { SessionDirs, type Publish } from "../../src/daemon/session-dirs";
import { sessionConfigFiles } from "../../src/daemon/session-configs";
import { HeldStores, ephemeralProfile } from "../../src/daemon/held-stores";
import { publishByRenameAsync } from "../../src/utils/atomic-write";
import type { DaemonLogger } from "../../src/utils/logger";
import { NOT_HEARD } from "../helpers/held-storage";
import { ORDER_PERIOD_MS } from "../../src/daemon/held-file";
import { reportText } from "../../src/daemon/foundations/stored-file";
import type { Timekeeper } from "../../src/time";
import { heldClock } from "../helpers/held-clock";
import { eventually } from "../helpers/test-end";
import { throughout } from "../../scripts/lib/until";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { picksOf } from "../helpers/stored-state";

const S1 = sessionIdOf("s1");
const S2 = sessionIdOf("s2");
const A_2 = sessionIdOf("a");
const B = sessionIdOf("b");
const C = sessionIdOf("c");

// A pick that is no setting's, so the picks' file is what keeps it: a
// setting's pick is kept in the session's config layer.
const PICK = "t";

describe("the session state's file", () => {
  let dir: string;
  // The root of the session directories, and the single file that held every
  // session before them.
  let root: string;
  let legacy: string;
  // Where the bar says the picks are kept.
  let files: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "session-state-test-"));
    root = join(dir, "sessions");
    legacy = join(dir, "session-state.json");
    files = join(root, "*", SESSION_STATE_FILE.file);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  // A daemon over the file: the host's held stores, loaded as it serves, and
  // a renderer built from them, each of its writes taken as a turn's are.
  const daemonOver = (
    session: SessionFileStorage<SessionPicks>,
    maxSessions?: number,
    clock: Pick<Timekeeper, "after"> = systemTimekeeper,
  ) => {
    const stores = new HeldStores(
      {
        ...ephemeralProfile(),
        session,
        // A setting's pick is kept in the session's config layer.
        config: sessionConfigFiles(
          new SessionDirs(root, systemTimekeeper),
          () => {},
        ),
      },
      clock,
      () => {},
      NOT_HEARD,
    );
    const [load] = stores.load();
    const { sessions, configs } = stores.current();
    const state = new SessionState(sessions, maxSessions, configs);
    const turn = (write: (state: SessionState) => void): void => {
      write(state);
      stores.take([...state.drain(), ...state.drainConfigs()]);
    };
    return { state, turn, stores, said: reportText(load!) };
  };
  // What the file reads as, as a load finds it.
  const readOf = (
    session: SessionFileStorage<SessionPicks>,
  ): Loaded<SessionPicks> => {
    const { result } = session.observe();
    if (result.kind === "failed") throw new Error(result.reason);
    return result.value;
  };
  // The picks' storage over the session directories under `at`, as a profile
  // builds it.
  const storage = (
    log?: DaemonLogger,
    {
      at = root,
      kind = SESSION_STATE_FILE,
      debounceMs = 0,
      publish,
    }: {
      readonly at?: string;
      readonly kind?: SessionFileKind<SessionPicks>;
      readonly debounceMs?: number;
      readonly publish?: Publish;
    } = {},
  ) =>
    new SessionFile(
      kind.name,
      new SessionDirs(at, systemTimekeeper, log).file(kind, legacy, publish),
      systemTimekeeper,
      debounceMs,
      log,
    );
  // A session's picks file, in its own directory.
  const fileOf = (session: string, at: string = root): string =>
    join(at, session, SESSION_STATE_FILE.file);
  const sessionDirs = (): string[] =>
    existsSync(root) ? fs.readdirSync(root) : [];
  // Every session's picks as the disk holds them, oldest first: the files'
  // modified times are the order a load reads.
  const onDisk = (): Record<string, unknown> =>
    Object.fromEntries(
      sessionDirs()
        .filter((session) => existsSync(fileOf(session)))
        .map((session) => ({ session, at: statSync(fileOf(session)).mtimeMs }))
        .sort((a, b) => a.at - b.at)
        .map(({ session }) => [
          session,
          JSON.parse(readFileSync(fileOf(session), "utf8")),
        ]),
    );
  // A session's file as no save wrote it, modified at `seconds`.
  const writtenByHand = (
    session: string,
    bytes: string,
    seconds?: number,
  ): void => {
    fs.mkdirSync(join(root, session), { recursive: true });
    writeFileSync(fileOf(session), bytes);
    if (seconds !== undefined) fs.utimesSync(fileOf(session), seconds, seconds);
  };
  // What a session's directory keeps of a file set aside.
  const asideOf = (session: string): string[] =>
    fs.readdirSync(join(root, session)).filter((f) => f.includes(".unread-"));

  // A daemon started after one closed reads what it closed with: flushed so
  // no debounced write outlives the temp dir.
  const restarted = async (maxSessions?: number) => {
    const daemon = daemonOver(storage(), maxSessions);
    await daemon.stores.close();
    return daemon.state;
  };

  // [LAW:no-ambient-temporal-coupling] What lands after a daemon closed stays
  // in memory: a late write can't land over the file a next daemon took up.
  it("a write after close reaches memory and not the file", async () => {
    const session = storage();
    const { state, turn, stores } = daemonOver(session);
    turn((s) => s.set(S1, PICK, "nord"));
    await stores.close();
    const closedWith = readFileSync(fileOf(S1), "utf8");
    expect(JSON.parse(closedWith)).toEqual({ [PICK]: "nord" });

    turn((s) => s.set(S1, PICK, "dracula"));
    expect(state.get(S1, PICK)).toBe("dracula");
    expect(stores.current().sessions[S1]).toEqual({ [PICK]: "dracula" });
    await session.flush();
    expect(readFileSync(fileOf(S1), "utf8")).toBe(closedWith);
    expect(onDisk()).toEqual({ s1: { [PICK]: "nord" } });
  });

  // [LAW:nothing-unseen] Each flush says what it wrote, how long it took,
  // and how much of that it held the daemon's one thread.
  it("each flush logs the files, bytes and sessions it wrote and how long it took", async () => {
    const logged: string[] = [];
    const session = storage((_level, line) => logged.push(line));
    session.save(new Map([[S1, picksOf({ theme: "dracula" })]]));
    await session.flush();
    const bytes = Buffer.byteLength(readFileSync(fileOf(S1), "utf8"));
    expect(logged.at(-1)).toMatch(
      new RegExp(
        `^session-state saved written=1 touched=0 removed=0 bytes=${bytes} sessions=1 took=\\d+ms held=\\d+ms$`,
      ),
    );
  });

  // [LAW:parse-dont-validate] The former single file's keys cross the session
  // id checkpoint on load: a refused key is reported and dropped, and the
  // sessions beside it load whole. No directory can be named this key, so
  // only that file can hold it.
  it("a stored key the session id checkpoint refuses is reported and not loaded", async () => {
    writeFileSync(
      legacy,
      JSON.stringify({ "a/b": { theme: "nord" }, [S1]: { theme: "dracula" } }),
    );
    const { sessions, dropped } = readOf(storage());
    expect([...sessions]).toEqual([[S1, { theme: "dracula" }]]);
    expect(dropped).toEqual([
      {
        session: "a/b",
        part: null,
        why: expect.stringMatching(/^session id contains a path separator/),
      },
    ]);
  });

  // Disk sync completes on the machine’s schedule within the owning test.
  const settled = (done: () => boolean): Promise<void> =>
    eventually(done, "the write's landing");

  // The debounced write reaches the disk off the daemon's thread: no flush is
  // called, and the file still lands whole, owner-only.
  it("a debounced save lands on disk by itself and says so", async () => {
    const logged: string[] = [];
    storage((_level, line) => logged.push(line)).save(
      new Map([[S1, picksOf({ theme: "nord" })]]),
    );
    await settled(() =>
      logged.some((l) => l.startsWith("session-state saved")),
    );
    expect(onDisk()).toEqual({ s1: { theme: "nord" } });
    expect(statSync(fileOf(S1)).mode & 0o777).toBe(0o600);
  });

  // A flush the disk refuses drops nothing: it rejects with the reason, the
  // snapshot stays pending, and the next flush lands it.
  it("a flush the disk refuses rejects and leaves its snapshot for the next flush", async () => {
    const logged: string[] = [];
    const session = storage((_level, line) => logged.push(line));
    const spy = jest
      .spyOn(fs.promises, "writeFile")
      .mockRejectedValueOnce(
        Object.assign(new Error("ENOSPC: no space"), { code: "ENOSPC" }),
      );
    try {
      session.save(new Map([[S1, picksOf({ theme: "nord" })]]));
      await expect(session.flush()).rejects.toThrow(
        expect.objectContaining({ code: "ENOSPC" }),
      );
    } finally {
      spy.mockRestore();
    }
    expect(onDisk()).toEqual({});
    expect(logged.filter((l) => l.includes("save failed"))).toHaveLength(1);
    await session.flush();
    expect(onDisk()).toEqual({ s1: { theme: "nord" } });
  });

  // A snapshot its kind cannot encode fails that one write, and the next
  // write still runs.
  it("a snapshot that cannot be encoded fails its write, not every later one", async () => {
    const logged: string[] = [];
    let encodable = false;
    const session = storage((_level, line) => logged.push(line), {
      kind: {
        ...SESSION_STATE_FILE,
        record: (kv) => {
          if (!encodable) throw new Error("not encodable");
          return kv;
        },
      },
    });
    session.save(new Map([[S1, picksOf({ theme: "nord" })]]));
    await expect(session.flush()).rejects.toThrow("not encodable");
    encodable = true;
    await session.flush();
    expect(onDisk()).toEqual({ s1: { theme: "nord" } });
  });

  // A disk that refuses a write is retried by the next save or shutdown's
  // flush, not on a timer: an idle daemon does not spin on it.
  it("a debounced write the disk refuses is tried once, not on a timer", async () => {
    const blocked = join(dir, "not-a-folder");
    writeFileSync(blocked, "");
    const logged: string[] = [];
    storage((_level, line) => logged.push(line), { at: blocked }).save(
      new Map([[S1, picksOf({ theme: "nord" })]]),
    );
    await settled(() => logged.some((l) => l.includes("save failed")));
    await throughout(
      () => logged.filter((l) => l.includes("save failed")).length === 1,
      "one failed write, not retried",
      100,
    );
  });

  it("survives a daemon restart: a fresh instance reads identical values", async () => {
    const first = daemonOver(storage());
    first.turn((s) => s.set(S1, "theme", "dracula"));
    first.turn((s) => s.set(S1, "displayStyle", "capsule"));
    first.turn((s) => s.set(S2, "endcaps", "plain"));
    await first.stores.close();

    const reborn = await restarted();
    expect(reborn.get(S1, "theme")).toBe("dracula");
    expect(reborn.get(S1, "displayStyle")).toBe("capsule");
    expect(reborn.get(S2, "endcaps")).toBe("plain");
  });

  it("clear() persists removal across a restart", async () => {
    const first = daemonOver(storage());
    first.turn((s) => s.set(S1, "endcaps", "plain"));
    first.turn((s) => s.clear(S1, "endcaps"));
    await first.stores.close();

    expect((await restarted()).get(S1, "endcaps")).toBeNull();
    // A setting's pick is kept in the session's config layer, and a session
    // left holding nothing keeps no directory.
    expect(sessionDirs()).toEqual([]);
  });

  // [LAW:types-are-the-program] Both copies are ordered by write, so the
  // file keeps the recency the renderer's bound evicts by.
  it("a restart keeps the order the sessions were last written in", async () => {
    const first = daemonOver(storage());
    first.turn((s) => s.set(A_2, "t", "1"));
    first.turn((s) => s.set(B, "t", "2"));
    first.turn((s) => s.set(A_2, "t", "3"));
    await first.stores.close();
    expect(Object.keys(onDisk())).toEqual(["b", "a"]);

    const reborn = await restarted(2);
    reborn.set(C, "t", "4");
    expect(reborn.get(B, "t")).toBeNull();
    expect(reborn.get(A_2, "t")).toBe("3");
  });

  it("debounces: no write before the window elapses, then one atomic file", async () => {
    jest.useFakeTimers();
    try {
      const session = storage(undefined, { debounceMs: 500 });
      session.save(new Map([[S1, picksOf({ theme: "nord" })]]));
      session.save(new Map([[S1, picksOf({ theme: "nord", style: "muted" })]]));
      jest.advanceTimersByTime(499);
      expect(existsSync(fileOf(S1))).toBe(false);

      // The window elapses; the write then reaches the disk off the thread.
      jest.advanceTimersByTime(1);
      jest.useRealTimers();
      await settled(() => existsSync(fileOf(S1)));

      const reborn = await restarted();
      expect(reborn.get(S1, "theme")).toBe("nord");
      expect(reborn.get(S1, "style")).toBe("muted");
    } finally {
      jest.useRealTimers();
    }
  });

  it("corrupt file hydrates to empty state, not a throw", async () => {
    writtenByHand(S1, "{ not valid json");
    const ss = await restarted();
    expect(ss.get(S1, "theme")).toBeNull();
  });

  // A restart keeps the sessions in use: one heard since the last write with
  // nothing moved keeps its place by the order the store wrote at its close.
  it("a restart at the bound keeps a session heard since the last write", async () => {
    const first = daemonOver(storage(), 2);
    first.turn((s) => s.set(A_2, "t", "1"));
    first.turn((s) => s.set(B, "t", "2"));
    first.turn((s) => s.heard(A_2));
    await first.stores.close();
    expect(Object.keys(onDisk())).toEqual(["b", "a"]);

    const reborn = await restarted(2);
    reborn.set(C, "t", "3");
    expect(reborn.get(A_2, "t")).toBe("1");
    expect(reborn.get(B, "t")).toBeNull();
  });

  // Killed with no close, the file holds the order the period last wrote.
  it("a restart after a kill inside the order period keeps the order the period wrote", async () => {
    const clock = heldClock(new Date(1_000_000));
    const session = storage();
    const first = daemonOver(session, 3, clock);
    first.turn((s) => s.set(A_2, "t", "1"));
    first.turn((s) => s.set(B, "t", "2"));
    first.turn((s) => s.set(C, "t", "3"));
    await session.flush();
    first.turn((s) => s.heard(A_2));
    clock.advance(ORDER_PERIOD_MS);
    // What a kill loses: a hearing after the period's write.
    first.turn((s) => s.heard(B));
    await session.flush();
    expect(Object.keys(onDisk())).toEqual(["b", "c", "a"]);

    const reborn = await restarted(3);
    reborn.set(sessionIdOf("d"), "t", "4");
    expect(reborn.get(B, "t")).toBeNull();
    expect(reborn.get(A_2, "t")).toBe("1");
  });

  it("wrong-shape file hydrates to empty state", async () => {
    writtenByHand(S1, JSON.stringify({ theme: 42 }));
    const ss = await restarted();
    expect(ss.get(S1, "theme")).toBeNull();
  });

  it("missing file hydrates to empty state", async () => {
    const ss = await restarted();
    expect(ss.get(S1, "theme")).toBeNull();
  });

  it("bounds the store: oldest idle session is evicted past the cap", async () => {
    const ss = new SessionState(undefined, 2);
    ss.set(A_2, "theme", "1");
    ss.set(B, "theme", "2");
    ss.set(C, "theme", "3"); // pushes "a" out
    expect(ss.get(A_2, "theme")).toBeNull();
    expect(ss.get(B, "theme")).toBe("2");
    expect(ss.get(C, "theme")).toBe("3");
  });

  // A read moves nothing, so the host's copy, which hears only writes, is
  // ordered as this one is.
  it("a read does not protect a session from eviction", async () => {
    const ss = new SessionState(undefined, 2);
    ss.set(A_2, "theme", "1");
    ss.set(B, "theme", "2");
    ss.get(A_2, "theme");
    ss.set(C, "theme", "3");
    expect(ss.get(A_2, "theme")).toBeNull();
    expect(ss.get(B, "theme")).toBe("2");
  });

  it("over-cap files are trimmed on hydrate and the trim is persisted to disk", async () => {
    writtenByHand(A_2, JSON.stringify({ t: "1" }), 1_000);
    writtenByHand(B, JSON.stringify({ t: "2" }), 2_000);
    writtenByHand(C, JSON.stringify({ t: "3" }), 3_000);
    const { state, turn, stores } = daemonOver(storage(), 2);
    // Oldest (first modified) dropped; the two most-recent survive — and the
    // host hears the trim with the first turn, whatever it wrote.
    expect(state.get(A_2, "t")).toBeNull();
    turn(() => {});
    await stores.close();
    expect(Object.keys(onDisk())).toEqual(["b", "c"]);
    expect(sessionDirs().sort()).toEqual(["b", "c"]);
  });

  it("clear() of the last key removes the session entirely (no empty husk)", async () => {
    const session = storage();
    const { turn, stores } = daemonOver(session);
    turn((s) => s.set(S1, PICK, "plain"));
    await session.flush();
    expect(onDisk()).toEqual({ s1: { [PICK]: "plain" } });
    turn((s) => s.clear(S1, PICK));
    await stores.close();
    expect(onDisk()).toEqual({});
    expect(sessionDirs()).toEqual([]);
  });

  it("clear() promotes a surviving session so it isn't evicted early", async () => {
    const ss = new SessionState(undefined, 2);
    ss.set(A_2, "theme", "1");
    ss.set(A_2, "style", "x");
    ss.set(B, "theme", "2"); // order: a, b
    ss.clear(A_2, "style"); // "a" survives (still has theme) → promoted to b, a
    ss.set(C, "theme", "3"); // evicts the now-oldest "b", not "a"
    expect(ss.get(A_2, "theme")).toBe("1");
    expect(ss.get(B, "theme")).toBeNull();
  });

  it("a failed write keeps pending and retries on the next flush", async () => {
    // The root is a regular file, so the session's mkdir/write/rename fails.
    const blocker = join(dir, "blocker");
    writeFileSync(blocker, "");
    const badPath = fileOf(S1, blocker);
    const session = storage(undefined, { at: blocker });
    session.save(new Map([[S1, picksOf({ theme: "nord" })]]));
    // The write fails; the snapshot must NOT be dropped.
    await expect(session.flush()).rejects.toThrow(/ENOTDIR/);
    expect(existsSync(badPath)).toBe(false);
    // Make the path writable, then flush again — the retained snapshot lands.
    rmSync(blocker);
    await session.flush();
    expect(JSON.parse(readFileSync(badPath, "utf8"))).toEqual({
      theme: "nord",
    });
  });

  it("writes the state file with owner-only (no group/other) permissions", async () => {
    const session = storage();
    session.save(new Map([[S1, picksOf({ theme: "nord" })]]));
    await session.flush();
    expect(statSync(fileOf(S1)).mode & 0o077).toBe(0);
  });

  // [LAW:behavior-not-structure] No save makes a `__proto__` directory, so
  // these files are written by hand.
  it("a __proto__ directory is dropped by name and pollutes nothing", async () => {
    writtenByHand("__proto__", '{"theme": "evil"}');
    writtenByHand(S1, '{"theme": "nord"}');
    const { sessions, dropped } = readOf(storage());
    expect([...sessions]).toEqual([[S1, { theme: "nord" }]]);
    expect(({} as Record<string, unknown>)["theme"]).toBeUndefined();
    expect(dropped).toEqual([
      {
        session: "__proto__",
        part: null,
        why: 'session id is "__proto__", which is never a session id',
      },
    ]);
  });

  // [LAW:nothing-unseen] A load says what it dropped, and a missing file has
  // nothing to say.
  it("a load says what it dropped, and a missing file says nothing", async () => {
    const missing = daemonOver(storage());
    expect(missing.said).toBeNull();
    await missing.stores.close();
    writtenByHand(
      "s1",
      JSON.stringify({ theme: "nord", "menus.edit_default_insertSeg": "x" }),
    );
    writtenByHand("s2", JSON.stringify({ theme: 42 }));
    writtenByHand("s3", JSON.stringify({}));
    const { state, said, stores } = daemonOver(storage());
    expect(state.get(S1, "theme")).toBe("nord");
    // The directories are read in the order the disk lists them, so the
    // order of what the load says is the disk's.
    const lead = `Session picks (${files}): the load dropped what this build does not read: `;
    expect(said!.startsWith(lead)).toBe(true);
    expect(said!.slice(lead.length).split("; ").sort()).toEqual([
      'a session (its value has a "theme" that is not a string) in "s2"',
      'a session (its value holds no picks) in "s3"',
      'menus.edit_default_insertSeg (no menu is keyed that way in this build) in "s1"',
    ]);
    await stores.close();
  });

  // [LAW:no-silent-failure] Nothing is written over bytes the store could not
  // read: the former single file is set aside beside itself, and the store
  // saves on from empty, into the sessions' directories.
  it.each([
    ["a stray byte", '{"s1":{"theme":"nord"}}x', /is not JSON/],
    [
      "a top level that is no object of sessions",
      '["s1"]',
      /is not an object keyed by session/,
    ],
  ])(
    "a former single file holding %s is kept beside itself, and the store saves on",
    async (_name, bytes, reason) => {
      writeFileSync(legacy, bytes);
      const { turn, said, stores } = daemonOver(storage());
      turn((s) => s.set(S2, PICK, "dracula"));
      await stores.close();
      const [aside] = fs.readdirSync(dir).filter((f) => f.includes(".unread-"));
      expect(readFileSync(join(dir, aside!), "utf8")).toBe(bytes);
      expect(existsSync(legacy)).toBe(false);
      expect(onDisk()).toEqual({ s2: { [PICK]: "dracula" } });
      expect(said).toMatch(reason);
      expect(said).toContain(
        `it is kept as ${join(dir, aside!)}, and the store started again from empty`,
      );
    },
  );

  // [LAW:no-silent-failure] One session's file that did not read is that
  // session's alone: the load names it and drops it, the sessions beside it
  // load, and before the first write it is set aside beside itself, so no
  // write lands over its bytes.
  it.each([
    ["a stray byte", '{"t":"nord"}x', /state\.json is not JSON/],
    ["a value that is no picks", '["t"]', /its value /],
  ])(
    "a session's file holding %s is dropped by name and kept beside itself, and the store saves on",
    async (_name, bytes, reason) => {
      writtenByHand(S1, bytes, 1_000);
      writtenByHand(A_2, JSON.stringify({ [PICK]: "kept" }), 2_000);
      const logged: string[] = [];
      const { state, turn, said, stores } = daemonOver(
        storage((_level, line) => logged.push(line)),
      );
      expect(state.get(S1, PICK)).toBeNull();
      expect(state.get(A_2, PICK)).toBe("kept");
      expect(said).toMatch(reason);
      expect(said).toContain('in "s1"');
      // Nothing is set aside before a write.
      expect(asideOf(S1)).toEqual([]);
      turn((s) => s.set(S2, PICK, "dracula"));
      await stores.close();
      const [aside, ...more] = asideOf(S1);
      expect(more).toEqual([]);
      expect(readFileSync(join(root, S1, aside!), "utf8")).toBe(bytes);
      expect(onDisk()).toEqual({
        a: { [PICK]: "kept" },
        s2: { [PICK]: "dracula" },
      });
      expect(logged).toContain(
        `${fileOf(S1)} did not read; kept as ${join(root, S1, aside!)}`,
      );
    },
  );

  // [LAW:single-enforcer] A link is set aside where it points, so it stays a
  // link and the unread bytes are never written over: the store saves on
  // into the sessions' directories.
  test("a symlinked former single file that does not read is kept beside its target, and the link stays a link", async () => {
    const target = join(dir, "dotfiles", "session-state.json");
    fs.mkdirSync(join(dir, "dotfiles"));
    writeFileSync(target, "{ not json");
    fs.symlinkSync(target, legacy);
    const { turn, said, stores } = daemonOver(storage());
    turn((s) => s.set(S2, PICK, "dracula"));
    await stores.close();
    const [aside, ...more] = fs.readdirSync(join(dir, "dotfiles"));
    expect(more).toEqual([]);
    expect(aside).toContain(".unread-");
    expect(readFileSync(join(dir, "dotfiles", aside!), "utf8")).toBe(
      "{ not json",
    );
    expect(fs.lstatSync(legacy).isSymbolicLink()).toBe(true);
    expect(onDisk()).toEqual({ s2: { [PICK]: "dracula" } });
    expect(said).toContain(`it is kept as ${join(dir, "dotfiles", aside!)}`);
  });

  it("a session's file the daemon may not read is kept beside itself, and the store saves on", async () => {
    writtenByHand(S1, JSON.stringify({ theme: "nord" }));
    using _denied = refuseFile(fileOf(S1), "openSync");
    const { turn, said, stores } = daemonOver(storage());
    turn((s) => s.set(S2, PICK, "dracula"));
    await stores.close();
    const [aside, ...more] = asideOf(S1);
    expect(more).toEqual([]);
    expect(JSON.parse(readFileSync(join(root, S1, aside!), "utf8"))).toEqual({
      theme: "nord",
    });
    expect(onDisk()).toEqual({ s2: { [PICK]: "dracula" } });
    expect(said).toMatch(/EACCES/);
    expect(said).toContain('in "s1"');
  });

  // [LAW:no-silent-failure] A former single file that can be neither read nor
  // set aside is never saved over, nothing is saved in its place, and the bar
  // says so for as long as the daemon runs.
  it("a former single file that can be neither read nor set aside is left as it was", async () => {
    writeFileSync(legacy, "{ not json");
    using _denied = refuseFile(legacy, "renameSync");
    const { turn, said, stores } = daemonOver(storage());
    turn((s) => s.set(S2, PICK, "dracula"));
    await stores.close();
    expect(readFileSync(legacy, "utf8")).toBe("{ not json");
    expect(fs.readdirSync(dir)).toEqual(["session-state.json"]);
    expect(said).toMatch(/setting it aside failed \(EACCES/);
  });

  // [LAW:no-silent-failure] A write behind has no caller to throw into, so
  // each write's outcome is told to whoever holds the file.
  it("tells each write's outcome, a failure with its error, then a landing", async () => {
    const refused = { value: true };
    const failure = new Error("ENOSPC: no space left on device");
    const told: Array<Error | null> = [];
    const refusing = storage(() => {}, {
      publish: {
        behind: async (at, body) => {
          if (refused.value) throw failure;
          await publishByRenameAsync(at, body, 0o600);
        },
        now: () => {
          throw new Error("this store writes behind");
        },
      },
    });
    refusing.landed((landed) => told.push(landed.ok ? null : landed.error));
    refusing.save(new Map([[S1, picksOf({ theme: "nord" })]]));
    await expect(refusing.flush()).rejects.toThrow("ENOSPC");
    expect(told).toEqual([failure]);
    refused.value = false;
    await refusing.flush();
    expect(told.at(-1)).toBeNull();
    expect(onDisk()).toEqual({ s1: { theme: "nord" } });
  });

  // [LAW:no-silent-failure] Only the file's JSON is read as corrupt: a throw
  // past it is a bug, and reaches the caller.
  it("a throw past the JSON parse is thrown, never read as a corrupt file", () => {
    writtenByHand(S1, JSON.stringify({ theme: "nord" }));
    const logged: string[] = [];
    const throwing = storage((_level, line) => logged.push(line), {
      kind: {
        ...SESSION_STATE_FILE,
        parse: () => {
          throw new Error("a bug in the parse");
        },
      },
    });
    expect(() => throwing.observe()).toThrow("a bug in the parse");
    expect(logged.join("\n")).not.toMatch(/corrupt JSON/);
  });
});
