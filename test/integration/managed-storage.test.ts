import { RefreshLedger } from "../../src/utils/refresh-ledger";
import { heldClock } from "../helpers/held-clock";
import { refuseFile } from "../helpers/refuse-file";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ManagedStorage,
  STORAGE_FILE_MAX_AGE_MS,
  STORAGE_SWEEP_EVERY_MS,
} from "../../src/daemon/cache/managed-storage";
import type { Delivery } from "../../src/daemon/foundations/stats-snapshot";
import {
  statIdentity,
  type FolderIdentity,
  type IdentityRead,
} from "../../src/utils/folder-identity";
import {
  DEBOUNCE_MS,
  systemWatchDirectory,
  WatcherRegistry,
  type WatcherCounters,
} from "../../src/daemon/cache/watchers";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { References } from "../../src/utils/references";
import { ABSENT, ok } from "../../src/utils/outcome";
import type { Lane } from "../../src/utils/reading";
import { laneOutcome } from "../helpers/answered";
import { whenObserved } from "../helpers/observed-value";
import { eventually, testAnswer, testChanges } from "../helpers/test-end";
import { manualDirectoryWatches } from "../../scripts/lib/draw-fixtures/directory-watches";
import { applyWatchWrite, untilWritten, type WatchWrite } from "../helpers/reload-signal";
import { handDelivery, type HandDelivery } from "../helpers/hand-delivery";
import { SourceFiles } from "../../src/daemon/source-files";

// [LAW:behavior-not-structure] The managed storage owner through what it
// shows: what a session's lane reads, the refresh and sweep events it writes,
// and the stats — never which internal function ran.

const A = sessionIdOf("session-a");
const B = sessionIdOf("session-b");

interface Rig {
  readonly ledger: RefreshLedger;
  readonly watches: ReturnType<typeof manualDirectoryWatches>;
  readonly root: string;
  readonly folder: string;
  readonly storage: ManagedStorage;
  readonly fileEvents: HandDelivery;
  readonly counters: WatcherCounters;
  readonly lines: string[];
  readonly logs: ReturnType<typeof testChanges>;
  file(sessionId: string, text: string): WatchWrite;
  write(sessionId: string, text: string): void;
  follow(): void;
  recheck(): void;
  // The folder's generation, as the owner's last event about it said.
  generation(): number;
}

const rigs: Rig[] = [];

function rig(
  opts: {
    clock?: typeof systemTimekeeper;
    nativeWatch?: boolean;
    identityOf?: IdentityRead;
    files?: SourceFiles;
  } = {},
): Rig {
  const watches = manualDirectoryWatches();
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "managed-storage-")),
  );
  const folder = path.join(root, "plug", "session");
  // The plugin's folder: the owner makes only the storage folder in it.
  fs.mkdirSync(path.dirname(folder));
  const counters: WatcherCounters = {
    watchersOpened: 0,
    watchersClosed: 0,
    watchRefusals: 0,
    watchErrors: 0,
    dirWatchesOpened: 0,
    dirWatchesClosed: 0,
  };
  const lines: string[] = [];
  const logs = testChanges();
  const logger = (level: string, msg: string) => {
    lines.push(`${level} ${msg}`);
    logs.notify();
  };
  const watchers = new WatcherRegistry({
    watchDirectory: opts.nativeWatch ? systemWatchDirectory : watches.open,
    clock: opts.clock ?? systemTimekeeper,
    counters,
    logger,
  });
  const fileEvents = handDelivery();
  const ledger = new RefreshLedger(logger);
  const storage = new ManagedStorage({
    ledger,
    clock: opts.clock ?? systemTimekeeper,
    watchers,
    logger,
    fileEvents,
    identityOf: opts.identityOf,
    files: opts.files,
  });
  const wanted = new Set([folder]);
  const file = (sessionId: string, text: string): WatchWrite => ({
    path: path.join(folder, `${sessionId}.json`), text, method: "replace",
  });
  const made: Rig = {
    ledger,
    watches,
    root,
    folder,
    storage,
    fileEvents,
    counters,
    lines,
    logs,
    // The program's contract: the whole file, renamed into place.
    file,
    write: (sessionId, text) => applyWatchWrite(file(sessionId, text)),
    follow: () => storage.follow(wanted),
    recheck: () => storage.recheck(wanted),
    generation() {
      const moved = lines.filter((l) =>
        l.startsWith(`info plugin storage generation folder=${folder} `),
      );
      return moved.length === 0
        ? 0
        : Number(/generation=(\d+)$/.exec(moved.at(-1)!)![1]);
    },
  };
  rigs.push(made);
  return made;
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  for (const r of rigs.splice(0)) {
    r.storage.close();
    fs.rmSync(r.root, { recursive: true, force: true });
  }
});

const answered = <T>(lane: Lane<T>, what: string) =>
  testAnswer(laneOutcome(lane, what), what);

// The owner's lines about its faults: one as each starts or changes, one as
// it clears.
const faultLines = (r: Rig): string[] =>
  r.lines.filter((l) => l.includes("plugin storage fault"));
const started = (cause: string) =>
  expect.stringMatching(
    new RegExp(`^warn plugin storage fault folder=\\S+ cause=${cause} reason=`),
  );
const cleared = (cause: string) =>
  expect.stringMatching(
    new RegExp(
      `^info plugin storage fault cleared folder=\\S+ cause=${cause}$`,
    ),
  );

// An identity read that fails, with EACCES, while `unreadable` says so.
const flakyIdentity =
  (unreadable: { now: boolean }): IdentityRead =>
  (folder) => {
    if (unreadable.now) throw new Error("EACCES: permission denied");
    return statIdentity(folder);
  };

const refreshes = (r: Rig, by: string): string[] =>
  r.lines.filter(
    (l) => l.includes("plugin storage refresh") && l.includes(`by=${by}`),
  );

describe("ManagedStorage reads", () => {
  test("a session's file: ok, absent with no file or blank text, failed naming the path", async () => {
    const r = rig();
    r.follow();
    const references = new References();
    const C = sessionIdOf("session-c");
    r.write(A, '{"ceiling": 350000}');
    r.write(C, "  \n");
    r.write(B, "{not json");
    expect(await answered(r.storage.declare(references, r.folder, A), "session A's file")).toEqual(
      ok({ ceiling: 350000 }),
    );
    expect(
      await answered(r.storage.declare(references, r.folder, sessionIdOf("nobody")), "the file of session nobody"),
    ).toEqual(ABSENT);
    expect(await answered(r.storage.declare(references, r.folder, C), "session C's file")).toEqual(
      ABSENT,
    );
    const bad = await answered(r.storage.declare(references, r.folder, B), "session B's file");
    expect(bad).toMatchObject({ kind: "failed" });
    expect(bad.kind === "failed" && bad.reason).toMatch(
      new RegExp(
        `^${path.join(r.folder, "session-b.json")}: JSON parse failed`,
      ),
    );
    expect(r.ledger.snapshot()).toMatchObject([
      { name: "plugin storage", refreshes: { first: 4 }, failures: 1 },
    ]);
    // Each read is one refresh event naming its file and its trigger.
    expect(refreshes(r, "first")).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `^info plugin storage refresh file=${path.join(r.folder, "session-a.json")} sharedBy=\\d+ by=first outcome=ok took=\\d+ms$`,
        ),
      ),
    );
    r.storage.follow(new Set());
  });

  test("the folder is created by a config declaration, before any session reads it", () => {
    const r = rig();
    expect(fs.existsSync(r.folder)).toBe(false);
    r.follow();
    expect(fs.statSync(r.folder).isDirectory()).toBe(true);
  });

  test("a plugin folder that is gone is not made again: its storage folder faults", async () => {
    const r = rig();
    fs.rmdirSync(path.dirname(r.folder));
    r.follow();
    expect(fs.existsSync(path.dirname(r.folder))).toBe(false);
    expect(
      await answered(r.storage.declare(new References(), r.folder, A), "session A's file, in a folder whose parent is gone"),
    ).toMatchObject({
      kind: "failed",
      reason: expect.stringContaining("could not be created: ENOENT"),
    });
  });

  test("a file waits for its folder to be followed before any bytes are read", async () => {
    const reads: string[] = [];
    const r = rig({
      files: new SourceFiles((file, signal) => {
        reads.push(file);
        return fs.promises.readFile(file, { encoding: "utf8", signal });
      }),
    });
    fs.mkdirSync(r.folder);
    r.write(A, '"kept file"');
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, before its folder is followed")).toEqual(ABSENT);
    expect(reads).toEqual([]);
    expect(r.watches.opened).toHaveLength(0);
    r.follow();
    await whenObserved(
      () => lane.current().kind === "ok",
      "the watch's first refresh",
    );
    expect(lane.current()).toEqual(ok("kept file"));
    expect(reads).toEqual([path.join(r.folder, `${A}.json`)]);
  });

  test("a program's write reaches its session's lane through the folder's watch", async () => {
    const r = rig({ nativeWatch: true });
    r.follow();
    r.write(A, '"a1"');
    const a = r.storage.declare(new References(), r.folder, A);
    await answered(a, "session A's file, through the folder's watch");
    // FSEvents drops what lands before its stream is armed, so the write is
    // made again until the lane reads it.
    await untilWritten(
      r.file(A, '"a2"'),
      () => {
        const now = a.current();
        return now.kind === "ok" && now.value === "a2";
      },
      "A's write",
    );
  });

  test("a write to session A's file re-reads A only", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"a1"');
    r.write(B, '"b1"');
    const references = new References();
    const a = r.storage.declare(references, r.folder, A);
    const b = r.storage.declare(references, r.folder, B);
    await answered(a, "session A's file, after its write");
    await answered(b, "session B's file");
    r.write(A, '"a2"');
    r.write(B, '"b2"');
    // The window names A's file, and the temp file beside it.
    r.watches.opened[0]!.changed(".session-a.tmp");
    r.watches.opened[0]!.changed("session-a.json");
    await whenObserved(() => {
      const now = a.current();
      return now.kind === "ok" && now.value === "a2";
    }, "A's write");
    expect(refreshes(r, "change")).toEqual([
      expect.stringContaining(`file=${path.join(r.folder, "session-a.json")} `),
    ]);
    expect(b.current()).toEqual(ok("b1"));
  });

  test("an unnamed event re-reads every referenced key in the folder, and only those", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"a1"');
    r.write(B, '"b1"');
    const references = new References();
    const loose = new References();
    const a = r.storage.declare(references, r.folder, A);
    const b = r.storage.declare(references, r.folder, B);
    const c = r.storage.declare(loose, r.folder, sessionIdOf("session-c"));
    await answered(a, "session A's file, under an unnamed event");
    await answered(b, "session B's file, under an unnamed event");
    await answered(c, "session C's file, under an unnamed event");
    loose.declare(() => {});
    r.write(A, '"a2"');
    r.write(B, '"b2"');
    r.watches.opened[0]!.changed(null);
    await whenObserved(() => {
      const [nowA, nowB] = [a.current(), b.current()];
      return (
        nowA.kind === "ok" &&
        nowA.value === "a2" &&
        nowB.kind === "ok" &&
        nowB.value === "b2"
      );
    }, "both referenced keys re-read");
    expect(refreshes(r, "change")).toHaveLength(2);
  });

  test("reference, release, write, reference again: the kept value draws until the re-read lands the write", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"before"');
    const references = new References();
    await answered(r.storage.declare(references, r.folder, A), "session A's file, kept by a reference");
    references.declare(() => {});
    r.write(A, '"while away"');
    // The event finds the key unreferenced: nothing reads.
    r.watches.opened[0]!.changed("session-a.json");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(refreshes(r, "change")).toHaveLength(0);
    const lane = r.storage.declare(references, r.folder, A);
    expect(lane.current()).toEqual(ok("before"));
    await whenObserved(() => {
      const now = lane.current();
      return now.kind === "ok" && now.value === "while away";
    }, "the first read after reacquiring the reference");
    expect(refreshes(r, "change")).toHaveLength(1);
  });

  test("a supersede holds back watch triggers until it resumes; two need both resumes", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"before"');
    const references = new References();
    const lane = r.storage.declare(references, r.folder, A);
    await answered(lane, "session A's file, under a supersede");
    const one = r.storage.supersede(r.folder, A);
    const two = r.storage.supersede(r.folder, A);
    expect(lane.current()).toMatchObject({ kind: "pending" });
    r.write(A, '"after"');
    r.watches.opened[0]!.changed("session-a.json");
    await new Promise((resolve) => setTimeout(resolve, 100));
    one();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lane.current()).toMatchObject({ kind: "pending" });
    expect(refreshes(r, "change")).toHaveLength(0);
    two();
    expect(await answered(lane, "session A's file, after the supersede resumes")).toEqual(ok("after"));
    expect(refreshes(r, "supersede")).toHaveLength(1);
    expect(refreshes(r, "change")).toHaveLength(0);
  });
});

describe("ManagedStorage watches", () => {
  test("repeated folder declarations and views coming and going share one watch", async () => {
    const r = rig();
    r.follow();
    for (let i = 0; i < 5; i++) {
      const view = new References();
      await answered(r.storage.declare(view, r.folder, sessionIdOf(`s${i}`)), `session s${i}'s file`);
      view.close();
      r.follow();
    }
    expect(r.generation()).toBe(0);
    expect(r.counters.watchersOpened).toBe(1);
    expect(r.storage.stats().folders).toBe(1);
    expect(r.counters.watchersClosed).toBe(0);
    r.storage.follow(new Set());
    expect(r.counters.watchersClosed).toBe(1);
    expect(r.storage.stats().folders).toBe(0);
  });

  test("an empty folder declaration closes the last watch", () => {
    const r = rig();
    r.follow();
    r.storage.follow(new Set());
    expect(r.counters.watchersClosed).toBe(1);
    expect(r.storage.stats().folders).toBe(0);
  });

  test("late declarations and config observations leave closed storage closed", () => {
    const r = rig();
    r.follow();
    r.storage.close();
    fs.rmdirSync(r.folder);
    r.follow();
    r.recheck();
    r.fileEvents.notify({ kind: "period" });
    expect(r.counters).toMatchObject({ watchersOpened: 1, watchersClosed: 1 });
    expect(r.storage.stats().folders).toBe(0);
    expect(fs.existsSync(r.folder)).toBe(false);
  });

  // An attribute change reaches a watch as the same "change" event on every
  // platform, xattr included, so these two stand for all of them.
  test("chmod and utimes on the folder leave its sources reading and open no watch", async () => {
    const r = rig({ nativeWatch: true });
    r.follow();
    r.write(A, '"a"');
    const lane = r.storage.declare(new References(), r.folder, A);
    await answered(lane, "session A's file, under chmod and utimes");
    const reads = (value: string) => () => {
      const now = lane.current();
      return now.kind === "ok" && now.value === value;
    };
    // FSEvents drops what lands before its stream is armed.
    await untilWritten(
      r.file(A, '"live"'),
      reads("live"),
      "the folder's watch live",
    );
    fs.chmodSync(r.folder, 0o700);
    fs.utimesSync(r.folder, new Date(), new Date());
    // The watch's events arrive in order, so whatever it made of the touches
    // has run once it reads the write after them.
    r.write(A, '"after"');
    await whenObserved(reads("after"), "the write after the touches");
    r.recheck();
    expect(r.generation()).toBe(0);
    expect(r.storage.stats()).toMatchObject({
      lost: 0,
      faults: { unusable: 0, refused: 0, error: 0 },
    });
    expect(r.counters.watchersOpened).toBe(1);
  });

  test("a folder removed under its watch is lost, and the next config observation is a new generation", async () => {
    const r = rig();
    r.follow();
    fs.rmSync(r.folder, { recursive: true });
    r.recheck();
    expect(r.generation()).toBe(1);
    r.write(A, '"fresh"');
    expect(await answered(r.storage.declare(new References(), r.folder, A), "session A's file, after its folder is removed")).toEqual(
      ok("fresh"),
    );
    expect(r.counters.watchersOpened).toBe(2);
    expect(r.counters.watchersClosed).toBe(1);
  });

  // [LAW:no-ambient-temporal-coupling] A config load no longer follows a
  // folder's loss, so its owner is the one that recovers it.
  // Not at once: a plugin folder being removed would have its storage folder
  // made in it again before its own removal, which then fails as not empty.
  test("a folder removed under its watch is made again by its owner at the next period, as a new generation, with no load's reference", async () => {
    const r = rig();
    r.follow();
    fs.rmSync(r.folder, { recursive: true });
    r.watches.opened[0]!.changed(path.basename(r.folder));
    await eventually(() => r.storage.stats().lost === 1, "the loss");
    expect(r.generation()).toBe(0);
    expect(fs.existsSync(r.folder)).toBe(false);
    r.fileEvents.notify({ kind: "period" });
    expect(r.generation()).toBe(1);
    expect(fs.statSync(r.folder).isDirectory()).toBe(true);
  });

  test("a referenced file whose folder is removed reads what the path holds now, not its last value", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"a"');
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, before its folder is removed")).toEqual(ok("a"));
    fs.rmSync(r.folder, { recursive: true });
    r.watches.opened[0]!.changed(path.basename(r.folder));
    await eventually(() => r.storage.stats().lost === 1, "the loss");
    await whenObserved(() => lane.current().kind !== "ok", "the re-read");
    expect(await answered(lane, "session A's file, after its folder is removed under it")).toEqual(ABSENT);
  });

  test("a folder that cannot be created is a standing fault of its sources, not a throw; the next config observation tries again", async () => {
    const r = rig();
    // A file where the folder's parent should be: mkdir fails ENOTDIR.
    fs.rmdirSync(path.dirname(r.folder));
    fs.writeFileSync(path.dirname(r.folder), "");
    r.follow();
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, in a folder that cannot be created")).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: expect.stringMatching(
        new RegExp(
          `^cannot refresh: ${r.folder} could not be created: ENOTDIR: .*; retried at the next config load or file-event check$`,
        ),
      ),
    });
    expect(r.storage.stats().faults).toMatchObject({ unusable: 1 });
    // The fault stands when the next config observation still cannot make it.
    r.recheck();
    expect(faultLines(r)).toEqual([started("unusable")]);
    expect(r.counters.watchersOpened).toBe(0);
    fs.rmSync(path.dirname(r.folder));
    fs.mkdirSync(path.dirname(r.folder));
    r.follow();
    expect(r.counters.watchersOpened).toBe(0);
    r.recheck();
    expect(r.counters.watchersOpened).toBe(1);
    expect(faultLines(r)).toEqual([started("unusable"), cleared("unusable")]);
    r.write(A, '"a"');
    // The lane carries across the generation, re-read once it opens.
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
    expect(lane.current()).toEqual(ok("a"));
  });

  test("a fault that stands across periods re-reads nothing and is told once", async () => {
    const r = rig();
    fs.rmdirSync(path.dirname(r.folder));
    fs.writeFileSync(path.dirname(r.folder), "");
    r.follow();
    const lane = r.storage.declare(new References(), r.folder, A);
    await answered(lane, "session A's file, under a standing fault");
    const reads = r.lines.filter((l) => l.includes("plugin storage refresh"));
    for (let i = 0; i < 3; i++) r.fileEvents.notify({ kind: "period" });
    r.recheck();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(r.lines.filter((l) => l.includes("plugin storage refresh"))).toEqual(
      reads,
    );
    expect(faultLines(r)).toEqual([started("unusable")]);
  });

  // Nothing asked the OS again, so nothing cleared.
  test("a faulted folder no longer followed settles an outstanding lane without reading the path", async () => {
    const reads: string[] = [];
    const r = rig({
      files: new SourceFiles((file, signal) => {
        reads.push(file);
        return fs.promises.readFile(file, { encoding: "utf8", signal });
      }),
    });
    r.watches.refused.add(r.folder);
    r.follow();
    r.write(A, '"must not read"');
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, in a faulted folder no longer followed")).toMatchObject({ kind: "failed" });
    r.storage.follow(new Set());
    await whenObserved(() => lane.current().kind === "absent", "the released folder to settle its previous fault");
    expect(lane.current()).toEqual(ABSENT);
    expect(reads).toEqual([]);
    expect(faultLines(r)).toEqual([started("refused")]);
    expect(r.storage.stats().folders).toBe(0);
  });

  test("a file where the folder should be is a standing fault of its sources, never a folder", async () => {
    const r = rig();
    fs.writeFileSync(r.folder, "");
    r.follow();
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, where its folder should be")).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: `cannot refresh: ${r.folder} could not be created: ${r.folder} is not a folder; retried at the next config load or file-event check`,
    });
    expect(r.storage.stats().faults).toMatchObject({ unusable: 1 });
  });

  // ext4 reuses a freed inode number: a folder deleted and created again can
  // carry the old device and inode. Only its birth time tells them apart.
  describe("a folder recreated with the same device and inode", () => {
    async function recreated() {
      let birth = 1n;
      const identityOf: IdentityRead = (folder) => {
        const real = statIdentity(folder);
        if (real === "gone") return real;
        const same: FolderIdentity = { dev: 7n, ino: 42n, birthtimeNs: birth };
        return same;
      };
      const clock = heldClock(new Date(0));
      const r = rig({ identityOf, clock });
      r.follow();
      const recreate = () => {
        fs.rmSync(r.folder, { recursive: true });
        fs.mkdirSync(r.folder);
        birth = 2n;
      };
      return { r, recreate, clock };
    }

    test("its own event first, then the config load: a new generation", async () => {
      const { r, recreate, clock } = await recreated();
      recreate();
      r.watches.opened[0]!.changed(path.basename(r.folder));
      clock.advance(DEBOUNCE_MS);
      expect(r.storage.stats().lost).toBe(1);
      r.recheck();
      expect(r.generation()).toBe(1);
    });

    test("the config load first, then its own event: the load counts the loss and opens a new generation, and the stale event marks nothing", async () => {
      const { r, recreate, clock } = await recreated();
      recreate();
      r.recheck();
      expect(r.generation()).toBe(1);
      const pending = clock.pending();
      r.watches.opened[0]!.changed(path.basename(r.folder));
      expect(clock.pending()).toBe(pending);
      clock.advance(DEBOUNCE_MS);
      r.recheck();
      expect(r.generation()).toBe(1);
      expect(r.storage.stats().lost).toBe(1);
    });
  });

  test("a refused watch is a standing fault on every source in the folder while the OS refuses it; the next config observation clears it in the same generation", async () => {
    const r0 = rig();
    r0.watches.refused.add(r0.folder);
    r0.follow();
    r0.write(A, '"a"');
    const lane = r0.storage.declare(new References(), r0.folder, A);
    expect(await answered(lane, "session A's file, behind a refused watch")).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: `cannot refresh: ${r0.folder} EMFILE: too many open files, watch '${r0.folder}'; retried at the next config load or file-event check`,
    });
    expect(r0.counters.watchRefusals).toBe(1);
    expect(r0.storage.stats().faults).toEqual({
      unusable: 0,
      unreadable: 0,
      refused: 1,
      error: 0,
    });
    r0.recheck();
    expect(faultLines(r0)).toEqual([started("refused")]);
    r0.watches.refused.clear();
    r0.follow();
    expect(faultLines(r0)).toEqual([started("refused")]);
    r0.recheck();
    expect(r0.generation()).toBe(0);
    expect(faultLines(r0)).toEqual([started("refused"), cleared("refused")]);
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
    expect(lane.current()).toEqual(ok("a"));
  });

  test("an error after open on a folder still there is the fault, and the referenced keys read it; the next config observation reopens the watch", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"a"');
    const lane = r.storage.declare(new References(), r.folder, A);
    await answered(lane, "session A's file, after an error on its open watch");
    r.watches.opened[0]!.emitter.emit("error", new Error("EIO: i/o error"));
    await whenObserved(() => lane.current().kind === "failed", "the fault");
    expect(lane.current()).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: `cannot refresh: ${r.folder} EIO: i/o error; retried at the next config load or file-event check`,
    });
    expect(r.counters.watchErrors).toBe(1);
    expect(r.storage.stats().faults).toEqual({
      unusable: 0,
      unreadable: 0,
      refused: 0,
      error: 1,
    });
    r.recheck();
    expect(r.generation()).toBe(0);
    expect(r.watches.opened).toHaveLength(2);
    expect(faultLines(r)).toEqual([started("error"), cleared("error")]);
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
  });

  test("a folder whose identity cannot be read is a standing fault that opens no watch, until a period reads it", async () => {
    const unreadable = { now: true };
    const r = rig({ identityOf: flakyIdentity(unreadable) });
    r.follow();
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, in a folder whose identity cannot be read")).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: `cannot refresh: ${r.folder} could not be read: EACCES: permission denied; retried at the next config load or file-event check`,
    });
    expect(r.counters.watchersOpened).toBe(0);
    expect(r.storage.stats().faults).toMatchObject({ unreadable: 1 });
    unreadable.now = false;
    r.write(A, '"a"');
    r.fileEvents.notify({ kind: "period" });
    expect(r.counters.watchersOpened).toBe(1);
    expect(faultLines(r)).toEqual([
      started("unreadable"),
      cleared("unreadable"),
    ]);
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
  });

  // A refusal at stat reaches the owner as unreadable, before any mkdir.
  test(
    "a folder there whose stat fails is unreadable, not unmade",
    async () => {
      const r = rig();
      fs.mkdirSync(r.folder, { recursive: true });
      using _denied = refuseFile(r.folder, "statSync");
      r.follow();
      const lane = r.storage.declare(new References(), r.folder, A);
      expect(await answered(lane, "session A's file, read on a period")).toMatchObject({
        kind: "failed",
        reason: expect.stringContaining(
          `${r.folder} could not be read: EACCES`,
        ),
      });
      expect(r.storage.stats().faults).toMatchObject({
        unreadable: 1,
        unusable: 0,
      });
    },
  );

  // A stat that fails says nothing of whether the folder moved.
  test("a stat that fails on a watched folder is a standing fault that keeps its generation and its watch", async () => {
    const unreadable = { now: false };
    const r = rig({ identityOf: flakyIdentity(unreadable) });
    r.follow();
    r.write(A, '"a"');
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, under a failing stat")).toEqual(ok("a"));
    unreadable.now = true;
    r.fileEvents.notify({ kind: "period" });
    await whenObserved(() => lane.current().kind === "failed", "the fault");
    expect(lane.current()).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: `cannot refresh: ${r.folder} could not be read: EACCES: permission denied; retried at the next config load or file-event check`,
    });
    unreadable.now = false;
    r.fileEvents.notify({ kind: "period" });
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
    expect(r.generation()).toBe(0);
    expect(r.counters).toMatchObject({ watchersOpened: 1, watchersClosed: 0 });
    expect(faultLines(r)).toEqual([
      started("unreadable"),
      cleared("unreadable"),
    ]);
  });

  test("a config observation that cannot make a watched folder again ends its generation", async () => {
    const r = rig();
    r.follow();
    fs.rmSync(r.folder, { recursive: true });
    fs.writeFileSync(r.folder, "");
    r.recheck();
    expect(r.counters.watchersClosed).toBe(1);
    expect(r.storage.stats()).toMatchObject({
      folders: 1,
      faults: { unusable: 1 },
    });
  });
});

// A watch the OS has stopped feeding reports nothing, as a quiet folder does;
// the owner's probe tells them apart. Fake intervals and clock turn the
// probe's period by hand; the registry's debounce stays real, so a fake
// watch's report lands one window later.
describe("ManagedStorage under the daemon's file-event delivery", () => {
  const STALLED_AT = Date.parse("2026-10-27T04:00:00.000Z");
  const stalled: Delivery = { kind: "stalled", missedSince: STALLED_AT };
  const delivering: Delivery = {
    kind: "delivering",
    unreported: [],
    missedSince: null,
  };
  // Long enough for a debounce window to close and nothing to follow it:
  // only for asserting that something did not happen.
  const quiet = () =>
    new Promise((resolve) => setTimeout(resolve, 3 * DEBOUNCE_MS));
  const stallReason = (folder: string) =>
    `cannot refresh: ${folder}: file events stopped at 2026-10-27T04:00:00.000Z; the OS has delivered none since, not even for a file the daemon wrote to test it`;
  const reads = (r: Rig) =>
    r.lines.filter((l) => l.includes("plugin storage refresh"));

  async function stalledRig() {
    const r = rig();
    r.follow();
    r.write(A, '"a"');
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, after a config observation")).toEqual(ok("a"));
    r.fileEvents.set(stalled, { kind: "moved" });
    await whenObserved(() => lane.current().kind === "failed", "the stall");
    return { r, lane, watch: r.watches.opened[0]! };
  }

  test("while delivery is stalled every referenced lane reads the stall, naming its folder and the span's start", async () => {
    const { r, lane } = await stalledRig();
    const other = r.storage.declare(new References(), r.folder, B);
    expect(lane.current()).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: stallReason(r.folder),
    });
    expect(await answered(other, "session B's file, while delivery is stalled")).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: stallReason(r.folder),
    });
    // A stall is not a loss: the generation is still the right one.
    r.recheck();
    expect(r.generation()).toBe(0);
    expect(r.storage.stats()).toMatchObject({ lost: 0 });
  });

  test("a catch-up re-reads every referenced lane, landing a write made during the span", async () => {
    const { r, lane } = await stalledRig();
    r.write(A, '"written during the stall"');
    r.fileEvents.set(delivering, {
      kind: "caught-up",
      since: STALLED_AT,
    });
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
    expect(lane.current()).toEqual(ok("written during the stall"));
  });

  test("a catch-up reached through unmeasured re-reads too, and no lane keeps the stall once delivery moves on", async () => {
    const { r, lane } = await stalledRig();
    r.fileEvents.set(
      {
        kind: "unmeasured",
        since: STALLED_AT + 60_000,
        reason: "the probe could not be written: ENOSPC",
        missedSince: STALLED_AT,
      },
      { kind: "moved" },
    );
    // Unmeasured reads the files as usual: the bar's row says delivery
    // cannot be checked.
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
    expect(lane.current()).toEqual(ok("a"));
    r.write(A, '"written while unmeasured"');
    r.fileEvents.set(
      { kind: "delivering", unreported: [1], missedSince: STALLED_AT },
      { kind: "moved" },
    );
    r.fileEvents.set(delivering, { kind: "caught-up", since: STALLED_AT });
    await whenObserved(
      () =>
        JSON.stringify(lane.current()) ===
        JSON.stringify(ok("written while unmeasured")),
      "the catch-up's re-read",
    );
  });

  test("a watch error during a stall is the fault its sources read", async () => {
    const { r, lane, watch } = await stalledRig();
    watch.emitter.emit("error", new Error("EIO: i/o error"));
    await whenObserved(
      () =>
        lane.current().kind === "failed" &&
        (lane.current() as { reason: string }).reason !== stallReason(r.folder),
      "the fault",
    );
    expect(lane.current()).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: `cannot refresh: ${r.folder} EIO: i/o error; retried at the next config load or file-event check`,
    });
    expect(r.storage.stats()).toMatchObject({
      faults: { unusable: 0, unreadable: 0, refused: 0, error: 1 },
    });
  });

  // The event naming the folder and the follower's event that reloads its
  // config ride one stream, which can drop both at once without a stall.
  test("a folder replaced while its own event was dropped is lost on the next period, and the next config observation is a new generation", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"a"');
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, after its folder is replaced")).toEqual(ok("a"));
    fs.rmSync(r.folder, { recursive: true });
    fs.mkdirSync(r.folder);
    r.write(A, '"in the new folder"');
    await quiet();
    expect(r.storage.stats()).toMatchObject({ lost: 0 });
    r.fileEvents.notify({ kind: "period" });
    expect(r.storage.stats()).toMatchObject({ lost: 1 });
    await whenObserved(
      () =>
        lane.current().kind === "ok" &&
        JSON.stringify(lane.current()) ===
          JSON.stringify(ok("in the new folder")),
      "the re-read from the path",
    );
    r.recheck();
    expect(r.generation()).toBe(1);
  });

  test("a folder removed under its watch is lost once, however many periods pass", async () => {
    const r = rig();
    r.follow();
    fs.rmSync(r.folder, { recursive: true });
    for (let i = 0; i < 4; i++) r.fileEvents.notify({ kind: "period" });
    await quiet();
    expect(r.storage.stats()).toMatchObject({
      lost: 1,
      faults: { unusable: 0, refused: 0, error: 0 },
    });
    expect(
      r.lines.filter((l) => l.startsWith("info plugin storage lost")),
    ).toHaveLength(1);
  });

  // The reload that would move a lost folder on rides the same stalled
  // service, so a file read once from the path would freeze there unreported.
  test("a stalled folder replaced at the path is lost, and its lanes keep reading the stall", async () => {
    const { r, lane } = await stalledRig();
    fs.rmSync(r.folder, { recursive: true });
    fs.mkdirSync(r.folder);
    r.write(A, '"in the new folder"');
    r.fileEvents.notify({ kind: "period" });
    await eventually(() => r.storage.stats().lost === 1, "the loss");
    await quiet();
    expect(lane.current()).toEqual({
      kind: "failed",
      failedAt: "read",
      reason: stallReason(r.folder),
    });
  });

  test("a stalled folder found lost reads the path again on the catch-up", async () => {
    const { r, lane } = await stalledRig();
    fs.rmSync(r.folder, { recursive: true });
    fs.mkdirSync(r.folder);
    r.write(A, '"in the new folder"');
    const beforeLoss = reads(r).length;
    r.fileEvents.notify({ kind: "period" });
    await eventually(() => r.storage.stats().lost === 1, "the loss");
    // Finish the loss refresh before counting the catch-up's reads.
    await eventually(
      () => reads(r).length > beforeLoss,
      "the lost folder's refresh",
    );
    const before = reads(r).length;
    r.fileEvents.set(delivering, { kind: "caught-up", since: STALLED_AT });
    await whenObserved(() => lane.current().kind === "ok", "the re-read");
    expect(lane.current()).toEqual(ok("in the new folder"));
    await quiet();
    expect(reads(r)).toHaveLength(before + 1);
  });

  // [LAW:no-ambient-temporal-coupling] The owner's own triggers ask the
  // registry again: no daemon wiring of its period reaches this rig.
  test.each([
    ["a period", (r: Rig) => r.fileEvents.notify({ kind: "period" })],
    [
      "a catch-up",
      (r: Rig) =>
        r.fileEvents.set(delivering, { kind: "caught-up", since: STALLED_AT }),
    ],
  ])(
    "a refused watch's fault clears at %s once the OS opens it, with no new load reference",
    async (_trigger, trigger) => {
      const r = rig();
      r.watches.refused.add(r.folder);
      r.follow();
      expect(r.storage.stats().faults).toMatchObject({ refused: 1 });
      r.watches.refused.clear();
      trigger(r);
      expect(r.generation()).toBe(0);
      expect(faultLines(r)).toEqual([started("refused"), cleared("refused")]);
    },
  );

  test("a period with delivery unchanged re-reads nothing", async () => {
    const r = rig();
    r.follow();
    r.write(A, '"a"');
    const lane = r.storage.declare(new References(), r.folder, A);
    expect(await answered(lane, "session A's file, on an unchanged period")).toEqual(ok("a"));
    const before = reads(r).length;
    for (let i = 0; i < 3; i++) r.fileEvents.notify({ kind: "period" });
    await quiet();
    expect(reads(r)).toHaveLength(before);
    expect(r.storage.stats()).toMatchObject({ lost: 0 });
  });
});

describe("ManagedStorage cleanup", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const age = (file: string, days: number) => {
    const at = new Date(Date.now() - days * DAY);
    fs.utimesSync(file, at, at);
  };

  test("a watch's opening removes only unreferenced files older than 30 days, and writes its event", async () => {
    const r = rig();
    fs.mkdirSync(r.folder);
    for (const sid of ["old", "referenced-old", "young"]) r.write(sid, "{}");
    fs.writeFileSync(path.join(r.folder, "old-notes.txt"), "");
    age(path.join(r.folder, "old.json"), 31);
    age(path.join(r.folder, "referenced-old.json"), 31);
    age(path.join(r.folder, "old-notes.txt"), 31);
    const references = new References();
    await answered(r.storage.declare(references, r.folder, sessionIdOf("referenced-old")), "the file of session referenced-old");
    r.follow();
    await r.logs.waitFor(
      () => r.lines.some((l) => l.includes("plugin storage sweep")),
      "the sweep's event",
    );
    expect(fs.readdirSync(r.folder).sort()).toEqual([
      "old-notes.txt",
      "referenced-old.json",
      "young.json",
    ]);
    expect(r.lines).toContainEqual(
      expect.stringMatching(
        new RegExp(
          `^info plugin storage sweep folder=${r.folder} scanned=3 removed=1 took=\\d+ms$`,
        ),
      ),
    );
  });

  test("a file gone between the listing and its removal leaves the rest of the sweep to run", async () => {
    const r = rig();
    fs.mkdirSync(r.folder);
    for (const sid of ["a", "b"]) {
      r.write(sid, "{}");
      age(path.join(r.folder, `${sid}.json`), 31);
    }
    const stat = fs.promises.stat;
    jest.spyOn(fs.promises, "stat").mockImplementationOnce(async (file) => {
      // Another sweep removes it first.
      fs.unlinkSync(file);
      return stat(file);
    });
    r.follow();
    await r.logs.waitFor(
      () => r.lines.some((l) => l.includes("plugin storage sweep")),
      "the sweep's event",
    );
    expect(fs.readdirSync(r.folder)).toEqual([]);
    expect(r.lines).toContainEqual(
      expect.stringMatching(
        /^info plugin storage sweep folder=\S+ scanned=2 removed=1 took=\d+ms$/,
      ),
    );
  });

  test("a referenced watch sweeps again once a day", async () => {
    jest.useFakeTimers({
      doNotFake: [
        "setTimeout",
        "clearTimeout",
        "setImmediate",
        "nextTick",
        "queueMicrotask",
      ],
    });
    const r = rig();
    r.follow();
    await r.logs.waitFor(
      () => r.lines.filter((l) => l.includes("sweep")).length === 1,
      "the opening sweep",
    );
    r.write(A, "{}");
    jest.setSystemTime(Date.now() + STORAGE_FILE_MAX_AGE_MS + DAY);
    jest.advanceTimersByTime(STORAGE_SWEEP_EVERY_MS);
    await r.logs.waitFor(
      () => r.lines.filter((l) => l.includes("sweep")).length === 2,
      "the daily sweep",
    );
    expect(r.lines.at(-1)).toMatch(/scanned=1 removed=1 /);
    expect(fs.existsSync(path.join(r.folder, "session-a.json"))).toBe(false);
  });
});
