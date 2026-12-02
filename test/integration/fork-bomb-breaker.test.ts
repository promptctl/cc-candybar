import fs from "node:fs";
import { hostOf } from "../../scripts/lib/host";
import { processProbe, worldOf, WORLD } from "../helpers/host";
import { readOwnStartTime } from "../../src/proc/process-fingerprint";
import { oldReleaseStartTime } from "../helpers/old-release";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

import {
  admitDaemon,
  countLiveEntries,
  daemonCeiling,
  decideBoot,
  listRegistryFiles,
  readRegistryEntry,
  realBreakerDeps,
  removeEntry,
  type BreakerDeps,
  type RegistryEntry,
} from "../../src/daemon/fork-bomb-breaker";

function freshDir(): string {
  return path.join(os.tmpdir(), `cc-candybar-breaker-${crypto.randomUUID()}`);
}

// ─── decideBoot: full input-space enumeration ────────────────────────────────
//
// [LAW:effects-at-boundaries] decideBoot is a pure fold — every branch is
// exercised here with plain values, no fs, no real processes.

describe("decideBoot (pure decision)", () => {
  test("not isolated → always allow, regardless of count or ceiling", async () => {
    expect(decideBoot(false, 0, 1).allow).toBe(true);
    expect(decideBoot(false, 999, 1).allow).toBe(true);
    expect(decideBoot(false, 0, 0).allow).toBe(true);
  });

  test("not isolated → reason cites exemption, not a count", async () => {
    const d = decideBoot(false, 5, 2);
    expect(d.reason).toMatch(/exempt/);
  });

  test("isolated, count below ceiling → allow", async () => {
    const d = decideBoot(true, 3, 16);
    expect(d.allow).toBe(true);
    expect(d.reason).toContain("3");
    expect(d.reason).toContain("16");
  });

  test("isolated, count one below ceiling (boundary) → allow", async () => {
    expect(decideBoot(true, 15, 16).allow).toBe(true);
  });

  test("isolated, count equal to ceiling (boundary) → deny", async () => {
    const d = decideBoot(true, 16, 16);
    expect(d.allow).toBe(false);
    expect(d.reason).toContain("16");
  });

  test("isolated, count above ceiling → deny", async () => {
    expect(decideBoot(true, 200, 16).allow).toBe(false);
  });

  test("isolated, zero ceiling, zero count → deny (no room at all)", async () => {
    expect(decideBoot(true, 0, 0).allow).toBe(false);
  });
});

// ─── countLiveEntries: pure fold over injected liveness + sweep ─────────────

describe("countLiveEntries (pure fold)", () => {
  const entry = (pid: number): RegistryEntry => ({
    path: `/fake/pid-${pid}.json`,
    identity: { pid, startTime: "st" },
  });

  test("empty list → 0, no sweep calls", async () => {
    const sweep = jest.fn();
    expect(await countLiveEntries([], async () => true, sweep)).toBe(0);
    expect(sweep).not.toHaveBeenCalled();
  });

  test("all live → counts every entry, never sweeps", async () => {
    const sweep = jest.fn();
    const entries = [entry(1), entry(2), entry(3)];
    expect(await countLiveEntries(entries, async () => true, sweep)).toBe(3);
    expect(sweep).not.toHaveBeenCalled();
  });

  test("all dead → counts 0, sweeps every entry", async () => {
    const sweep = jest.fn();
    const entries = [entry(1), entry(2)];
    expect(await countLiveEntries(entries, async () => false, sweep)).toBe(0);
    expect(sweep).toHaveBeenCalledTimes(2);
    expect(sweep).toHaveBeenCalledWith(entries[0]!.path);
    expect(sweep).toHaveBeenCalledWith(entries[1]!.path);
  });

  test("mixed live/dead → counts only live, sweeps only dead", async () => {
    const sweep = jest.fn();
    const live = entry(1);
    const dead = entry(2);
    const isSame = async (pid: number): Promise<boolean> =>
      pid === live.identity.pid;
    expect(await countLiveEntries([live, dead], isSame, sweep)).toBe(1);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(sweep).toHaveBeenCalledWith(dead.path);
  });
});

// ─── daemonCeiling: env var parsing ──────────────────────────────────────────

describe("daemonCeiling", () => {
  // The environment the test states: this worker's, with the ceiling set or absent.
  const ceilingEnv = (value?: string): NodeJS.ProcessEnv => {
    const env = { ...process.env };
    delete env["CC_CANDYBAR_DAEMON_CEILING"];
    if (value !== undefined) env["CC_CANDYBAR_DAEMON_CEILING"] = value;
    return env;
  };

  test("defaults to 16 when unset", async () => {
    expect(daemonCeiling(ceilingEnv())).toBe(16);
  });

  test("reads a valid positive override", async () => {
    expect(daemonCeiling(ceilingEnv("3"))).toBe(3);
  });

  test("falls back to default on garbage (non-numeric)", async () => {
    expect(daemonCeiling(ceilingEnv("not-a-number"))).toBe(16);
  });

  test("falls back to default on trailing garbage — a typo must not silently truncate (e.g. '160' fat-fingered as '16o')", async () => {
    expect(daemonCeiling(ceilingEnv("16o"))).toBe(16);
    // Not the truncated 16 — DEFAULT_CEILING also happens to be 16, so pin a
    // value where truncation and the default would visibly disagree.
    expect(daemonCeiling(ceilingEnv("32o"))).toBe(16);
  });

  test("falls back to default on zero or negative (a ceiling of 0 would refuse everything)", async () => {
    expect(daemonCeiling(ceilingEnv("0"))).toBe(16);
    expect(daemonCeiling(ceilingEnv("-5"))).toBe(16);
  });
});

// ─── readRegistryEntry / listRegistryFiles: real fs boundary ────────────────

describe("readRegistryEntry", () => {
  let dir: string;
  beforeEach(() => {
    dir = freshDir();
    fs.mkdirSync(dir, { recursive: true });
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("reads a valid entry", async () => {
    const p = path.join(dir, "pid-123.json");
    fs.writeFileSync(p, JSON.stringify({ pid: 123, startTime: "st" }));
    expect(readRegistryEntry(p)).toEqual({ pid: 123, startTime: "st" });
  });

  test("startTime absent → judged by pid alone (unfingerprinted host)", async () => {
    const p = path.join(dir, "pid-123.json");
    fs.writeFileSync(p, JSON.stringify({ pid: 123 }));
    expect(readRegistryEntry(p)).toEqual({ pid: 123, startTime: null });
  });

  test("missing file → null (its daemon released it since the listing)", async () => {
    expect(readRegistryEntry(path.join(dir, "pid-123.json"))).toBeNull();
  });

  // The pid is the entry's name; content only adds the start time.
  test("a start time that cannot be read leaves the entry judged by its pid alone", async () => {
    const corrupt = path.join(dir, "pid-123.json");
    fs.writeFileSync(corrupt, "{not json");
    // A folder at the entry's path reads EISDIR for any user, root included.
    const unreadable = path.join(dir, "pid-124.json");
    fs.mkdirSync(unreadable);
    const stranger = path.join(dir, "pid-125.json");
    fs.writeFileSync(stranger, JSON.stringify({ pid: 9, startTime: 5 }));
    const blank = path.join(dir, "pid-126.json");
    fs.writeFileSync(blank, JSON.stringify({ pid: 126, startTime: "" }));
    expect(
      [corrupt, unreadable, stranger, blank].map(readRegistryEntry),
    ).toEqual([
      { pid: 123, startTime: null },
      { pid: 124, startTime: null },
      { pid: 125, startTime: null },
      { pid: 126, startTime: null },
    ]);
  });

  test.each([
    "pid-x.json",
    "pid-0.json",
    "pid-.json",
    "pid--7.json",
    "stray.json",
  ])("a name admission never writes (%s) → null", async (name) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, JSON.stringify({ pid: 7, startTime: "st" }));
    expect(readRegistryEntry(p)).toBeNull();
  });
});

describe("listRegistryFiles", () => {
  let dir: string;
  beforeEach(() => {
    dir = freshDir();
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // A file at the registry's path reads ENOTDIR for any user, root included.
  test("a registry that cannot be listed throws, naming the error, never reads as empty", async () => {
    fs.writeFileSync(dir, "not a folder");
    expect(() => listRegistryFiles(dir)).toThrow(/ENOTDIR/);
  });

  test("lists only .json files, full paths", async () => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "pid-1.json"), "{}");
    fs.writeFileSync(path.join(dir, "stray.tmp"), "junk");
    const files = listRegistryFiles(dir);
    expect(files).toEqual([path.join(dir, "pid-1.json")]);
  });
});

// ─── realBreakerDeps.ensureDirSafe: symlinked-parent hijack, default vs
// override ────────────────────────────────────────────────────────────────
//
// [LAW:effects-at-boundaries] `lstatSync` only inspects a path's FINAL
// component; verifying just the leaf registry dir lets a symlinked PARENT be
// silently followed by `mkdirSync({recursive:true})`, after which the
// freshly-created leaf looks perfectly clean despite living inside
// attacker-controlled storage — the same class of attack
// `ensureSocketParentSafe` guards against for the socket path. Mirrors
// test/integration/daemon-socket-safety.test.ts's style: real tmp dirs, a real symlink.

describe("realBreakerDeps ensureDirSafe (registry directory safety)", () => {
  // The world the test states: this worker's environment with the registry
  // directory override absent, or set to `override`.
  const registryWorld = (override?: string) => {
    const env = { ...process.env };
    delete env["CC_CANDYBAR_DAEMON_REGISTRY_DIR"];
    if (override !== undefined)
      env["CC_CANDYBAR_DAEMON_REGISTRY_DIR"] = override;
    return worldOf(hostOf(env));
  };

  test("default (unoverridden) registry path refuses a symlinked parent", async () => {
    const real = freshDir();
    fs.mkdirSync(real, { mode: 0o700 });
    const link = freshDir();
    fs.symlinkSync(real, link);
    const registryDir = path.join(link, "daemons");
    try {
      expect(() =>
        realBreakerDeps(
          registryWorld(),
          "st",
          registryDir,
          () => {},
        ).ensureDirSafe(registryDir),
      ).toThrow(/symlink/);
    } finally {
      fs.unlinkSync(link);
      fs.rmSync(real, { recursive: true, force: true });
    }
  });

  test("default (unoverridden) registry path accepts a properly-owned parent", async () => {
    const root = freshDir();
    fs.mkdirSync(root, { mode: 0o700 });
    const registryDir = path.join(root, "daemons");
    try {
      expect(() =>
        realBreakerDeps(
          registryWorld(),
          "st",
          registryDir,
          () => {},
        ).ensureDirSafe(registryDir),
      ).not.toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  test("overridden registry path checks only the leaf, not its parent (a test tmpdir's parent is not a boundary this breaker owns)", async () => {
    const dir = freshDir();
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      // The parent here is os.tmpdir() itself, which on a shared-/tmp
      // platform would fail the two-level check — proving the override path
      // deliberately does not apply it.
      expect(() =>
        realBreakerDeps(registryWorld(dir), "st", dir, () => {}).ensureDirSafe(
          dir,
        ),
      ).not.toThrow();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ─── realBreakerDeps.writeEntry: no staged file left on a rename failure ───
//
// [LAW:no-silent-failure] listRegistryFiles only collects *.json, so a stray
// staged file would never be swept by anything: a failed rename removes it.

describe("realBreakerDeps writeEntry (no staged file left)", () => {
  test("rethrows and removes the staged file when the rename target can't accept it", async () => {
    const dir = freshDir();
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, "pid-123.json");
    // The staged write succeeds (a sibling file in an existing dir) while the
    // rename fails: renaming a file onto a non-empty directory is refused on
    // every platform, without ever touching the staged write.
    fs.mkdirSync(filePath);
    fs.writeFileSync(path.join(filePath, "occupied"), "");
    const identity = { pid: 123, startTime: "st" };
    try {
      expect(() =>
        realBreakerDeps(WORLD, "st", dir, () => {}).writeEntry(
          filePath,
          identity,
        ),
      ).toThrow();
      expect(fs.readdirSync(dir)).toEqual(["pid-123.json"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// [LAW:one-source-of-truth] Daemons of every release share the registry, and
// a release before this one counts an entry live by raw token equality against
// `ps`. An entry written today must still count under that rule, or an older
// daemon's sweep would delete a live daemon's entry and its count come short.
describe("realBreakerDeps writeEntry (read by older releases)", () => {
  test("an entry written today names its owner under the old rule (raw token equality with ps)", async () => {
    const dir = freshDir();
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, `pid-${process.pid}.json`);
    const old = await oldReleaseStartTime(process.pid);
    const startTime = await readOwnStartTime(
      process.pid,
      processProbe.startTime,
    );
    try {
      realBreakerDeps(WORLD, startTime, dir, () => {}).writeEntry(filePath, {
        pid: process.pid,
        startTime,
      });
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
        startTime: unknown;
      };
      expect(raw.startTime === old).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("realBreakerDeps removeFile (the sweep's removal)", () => {
  test("a dead entry it cannot remove is warned of, and the sweep goes on", () => {
    const dir = freshDir();
    const filePath = path.join(dir, "pid-123.json");
    fs.mkdirSync(path.join(filePath, "occupied"), { recursive: true });
    const warned: string[] = [];
    try {
      realBreakerDeps(WORLD, "st", dir, (m) => warned.push(m)).removeFile(
        filePath,
      );
      expect(warned).toEqual([
        expect.stringContaining("a dead entry could not be removed"),
      ]);
      expect(warned[0]).toContain(filePath);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an entry gone already is removed, with nothing said", () => {
    const warned: string[] = [];
    realBreakerDeps(WORLD, "st", freshDir(), (m) => warned.push(m)).removeFile(
      path.join(freshDir(), "pid-123.json"),
    );
    expect(warned).toEqual([]);
  });
});

// ─── admitDaemon: effect-layer orchestration over injected deps ────────────

describe("admitDaemon", () => {
  function baseDeps(overrides: Partial<BreakerDeps> = {}): BreakerDeps {
    return {
      isolated: true,
      registryDir: "/fake/registry",
      ceiling: 2,
      pid: 999,
      startTime: "my-start-time",
      isSameLiveProcess: async () => true,
      listFiles: () => [],
      readEntry: () => null,
      removeFile: jest.fn(),
      writeEntry: jest.fn(),
      ensureDirSafe: jest.fn(),
      ...overrides,
    };
  }

  test("exempt (not isolated) → allowed, never touches the registry", async () => {
    const ensureDirSafe = jest.fn();
    const listFiles = jest.fn(() => []);
    const writeEntry = jest.fn();
    const result = await admitDaemon(
      baseDeps({ isolated: false, ensureDirSafe, listFiles, writeEntry }),
    );
    expect(result.decision.allow).toBe(true);
    expect(result.registryPath).toBeNull();
    expect(ensureDirSafe).not.toHaveBeenCalled();
    expect(listFiles).not.toHaveBeenCalled();
    expect(writeEntry).not.toHaveBeenCalled();
  });

  test("isolated, below ceiling → allowed and writes its own entry", async () => {
    const writeEntry = jest.fn();
    const result = await admitDaemon(
      baseDeps({
        listFiles: () => ["/fake/registry/pid-1.json"],
        readEntry: () => ({ pid: 1, startTime: "st" }),
        isSameLiveProcess: async () => true, // the one existing entry is live
        writeEntry,
      }),
    );
    expect(result.decision.allow).toBe(true);
    expect(result.registryPath).toBe(
      path.join("/fake/registry", "pid-999.json"),
    );
    expect(writeEntry).toHaveBeenCalledWith(result.registryPath, {
      pid: 999,
      startTime: "my-start-time",
    });
  });

  test("isolated, at ceiling → refused, does not write an entry", async () => {
    const writeEntry = jest.fn();
    const result = await admitDaemon(
      baseDeps({
        ceiling: 1,
        listFiles: () => ["/fake/registry/pid-1.json"],
        readEntry: () => ({ pid: 1, startTime: "st" }),
        isSameLiveProcess: async () => true,
        writeEntry,
      }),
    );
    expect(result.decision.allow).toBe(false);
    expect(result.registryPath).toBeNull();
    expect(writeEntry).not.toHaveBeenCalled();
  });

  test("isolated, entries that name no process are excluded", async () => {
    const result = await admitDaemon(
      baseDeps({
        ceiling: 1,
        listFiles: () => ["/fake/registry/corrupt.json"],
        readEntry: () => null, // gone, or a name admission never writes
        isSameLiveProcess: async () => true,
      }),
    );
    // It never enters the live count, so a ceiling of 1 still has room for us.
    expect(result.decision.allow).toBe(true);
  });

  // The boot refuses on the throw (server.ts), naming it.
  test("isolated, a registry that cannot be listed rejects the admission with its error and registers nothing", async () => {
    const writeEntry = jest.fn();
    await expect(
      admitDaemon(
        baseDeps({
          listFiles: () => {
            throw new Error("EMFILE: too many open files, scandir");
          },
          writeEntry,
        }),
      ),
    ).rejects.toThrow(/EMFILE/);
    expect(writeEntry).not.toHaveBeenCalled();
  });

  test("isolated, dead sibling entries are swept and don't count against the ceiling", async () => {
    const removeFile = jest.fn();
    const result = await admitDaemon(
      baseDeps({
        ceiling: 1,
        listFiles: () => ["/fake/registry/pid-1.json"],
        readEntry: () => ({ pid: 1, startTime: "st" }),
        isSameLiveProcess: async () => false, // stale — pid 1 is gone
        removeFile,
      }),
    );
    expect(result.decision.allow).toBe(true);
    expect(removeFile).toHaveBeenCalledWith("/fake/registry/pid-1.json");
  });

  test("a pid-recycled ghost naming our OWN pid never counts as a live sibling, even when isSameLiveProcess says alive (the ps-unavailable fallback case)", async () => {
    // Simulates: a past incarnation crashed, left pid-999.json behind with a
    // DIFFERENT startTime; the OS later recycled pid 999 to us; `ps` is
    // unavailable so isSameLiveProcess's fallback (bare pidAlive) reads our
    // own pid as alive and would misclassify this ghost as live — a genuine
    // sibling would exhaust the ceiling of 1, but the ghost must not.
    const isSameLiveProcess = jest.fn(async () => true);
    const result = await admitDaemon(
      baseDeps({
        ceiling: 1,
        pid: 999,
        listFiles: () => ["/fake/registry/pid-999.json"],
        readEntry: () => ({ pid: 999, startTime: "a-past-incarnations-time" }),
        isSameLiveProcess,
      }),
    );
    expect(result.decision.allow).toBe(true);
    // Excluded before it ever reaches the liveness check at all.
    expect(isSameLiveProcess).not.toHaveBeenCalled();
  });
});

// ─── removeEntry: gone is removed, any other failure is said ───────────────

describe("removeEntry", () => {
  test("removes our entry", async () => {
    const removeFile = jest.fn();
    removeEntry("/fake/pid-42.json", removeFile);
    expect(removeFile).toHaveBeenCalledWith("/fake/pid-42.json");
  });

  test("an entry gone already is released", async () => {
    expect(() =>
      removeEntry("/fake/pid-42.json", () => {
        throw Object.assign(new Error("ENOENT: no such file or directory"), {
          code: "ENOENT",
        });
      }),
    ).not.toThrow();
  });

  // The shutdown step logs it (server.ts).
  test("a removal that fails throws its error", async () => {
    expect(() =>
      removeEntry("/fake/pid-42.json", () => {
        throw new Error("EACCES: permission denied, unlink");
      }),
    ).toThrow(/EACCES/);
  });
});
