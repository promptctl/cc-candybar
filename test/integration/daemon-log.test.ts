import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DaemonLog, MAX_BYTES, MAX_WAITING_BYTES } from "../../src/daemon/log";
import { systemTimekeeper } from "../../scripts/lib/system-clock";

// The log sink's contract (src/daemon/log.ts): a line is in the file once the
// log drains, every line logged before the process exits is in the file, and
// the file self-rotates at the size boundary, shifting .1→.2→.3 and dropping
// the oldest.
//
// [LAW:locality-or-seam] A log is built over the file it is given, so each
// scenario gets a fresh tmp dir and its own log: nothing here can reach the
// user's real daemon.log.

async function withFreshLog<T>(
  seed: (logFile: string) => void,
  fn: (
    dlog: (level: "info" | "warn" | "error", msg: string) => void,
    logFile: string,
    drained: () => Promise<void>,
    log: DaemonLog,
  ) => Promise<T> | T,
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-log-"));
  const log = new DaemonLog(path.join(dir, "cc-candybar", "daemon.log"), systemTimekeeper);
  try {
    const logFile = path.join(dir, "cc-candybar", "daemon.log");
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    seed(logFile);
    return await fn(log.log, logFile, () => log.drained(), log);
  } finally {
    // [LAW:single-enforcer] A line still on its way makes the directory again
    // once it is removed, so what was logged lands first, whatever the case did.
    await log.drained();
    log.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("DaemonLog", () => {
  test("never throws even when stderr, the last channel, fails too", async () => {
    await withFreshLog(
      (logFile) => {
        fs.rmSync(path.dirname(logFile), { recursive: true, force: true });
        fs.writeFileSync(path.dirname(logFile), "");
      },
      async (dlog, _logFile, drained) => {
        const spy = jest
          .spyOn(process.stderr, "write")
          .mockImplementation(() => {
            throw new Error("EPIPE");
          });
        try {
          expect(() => dlog("error", "uncaughtException: boom")).not.toThrow();
          // The disk refuses off the event loop, so the report to the failing
          // stderr comes once the log drains.
          await expect(drained()).resolves.toBeUndefined();
        } finally {
          spy.mockRestore();
        }
      },
    );
  });

  test("self-heals: a state dir removed mid-life is recreated for the next line", async () => {
    await withFreshLog(
      () => {},
      async (dlog, logFile, drained, log) => {
        dlog("info", "one");
        await drained();
        expect(log.breaks()).toBe(0);
        fs.rmSync(path.dirname(logFile), { recursive: true, force: true });
        const spy = jest
          .spyOn(process.stderr, "write")
          .mockImplementation(() => true);
        try {
          dlog("info", "two");
          await drained();
        } finally {
          spy.mockRestore();
        }
        dlog("info", "three");
        await drained();
        expect(fs.readFileSync(logFile, "utf8")).toMatch(/\[info\] three\n$/);
        // [LAW:one-source-of-truth] "one" is in no file now, so the log broke
        // off, and a record of what it said is forgotten by that.
        const broken = log.breaks();
        expect(broken).toBeGreaterThan(0);
        dlog("info", "four");
        await drained();
        expect(log.breaks()).toBe(broken);
      },
    );
  });

  test("a log another writer moved aside is not written into: the next line starts the file at the path", async () => {
    await withFreshLog(
      () => {},
      async (dlog, logFile, drained, log) => {
        dlog("info", "one");
        await drained();
        fs.renameSync(logFile, `${logFile}.1`);
        dlog("info", "two");
        await drained();
        expect(fs.readFileSync(`${logFile}.1`, "utf8")).not.toContain("two");
        expect(fs.readFileSync(logFile, "utf8")).toMatch(/^\S+ \[info\] two\n$/);
        // The file written now does not hold "one": one break.
        expect(log.breaks()).toBe(1);
      },
    );
  });

  test("never throws: an unwritable sink degrades to stderr, line intact", async () => {
    await withFreshLog(
      (logFile) => {
        // Replace the state dir with a FILE so mkdir and append both fail.
        fs.rmSync(path.dirname(logFile), { recursive: true, force: true });
        fs.writeFileSync(path.dirname(logFile), "");
      },
      async (dlog, _logFile, drained, log) => {
        const written: string[] = [];
        const spy = jest
          .spyOn(process.stderr, "write")
          .mockImplementation((chunk: string | Uint8Array) => {
            written.push(String(chunk));
            return true;
          });
        try {
          expect(() => dlog("error", "uncaughtException: boom")).not.toThrow();
          // The disk is asked off the event loop, so its refusal is reported
          // once the log drains.
          await drained();
        } finally {
          spy.mockRestore();
        }
        expect(written.join("")).toMatch(/\[error\] uncaughtException: boom\n.*unwritable/);
        // A line the disk refused is in no file: one break.
        expect(log.breaks()).toBe(1);
      },
    );
  });

  test("the line is in the file once the log drains", async () => {
    await withFreshLog(
      () => {},
      async (dlog, logFile, drained, log) => {
        dlog("warn", "a line");
        await drained();
        const text = fs.readFileSync(logFile, "utf8");
        expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T[^ ]+ \[warn\] a line\n$/);
        // Its first file opened and every line in it: no break.
        expect(log.breaks()).toBe(0);
      },
    );
  });

  test("rotates at the size boundary: .1→.2→.3, oldest dropped, count reset", async () => {
    await withFreshLog(
      (logFile) => {
        // A pre-existing log one line short of the boundary, plus three
        // generations, so this daemon "restart" inherits the on-disk size.
        fs.writeFileSync(logFile, "x".repeat(MAX_BYTES - 16));
        fs.writeFileSync(`${logFile}.1`, "gen1");
        fs.writeFileSync(`${logFile}.2`, "gen2");
        fs.writeFileSync(`${logFile}.3`, "gen3");
      },
      async (dlog, logFile, drained, log) => {
        dlog("info", "tips over");
        await drained();
        // Every line so far is in a file the log reads.
        expect(log.breaks()).toBe(0);
        // The tipping line landed in the file that then became .1. Sliced,
        // not regexed: `x+` over 5 MB overflows the regex stack on node 22.
        const seeded = MAX_BYTES - 16;
        const gen1 = fs.readFileSync(`${logFile}.1`, "utf8");
        expect(gen1.slice(0, seeded)).toBe("x".repeat(seeded));
        expect(gen1.slice(seeded)).toMatch(/^\d{4}-.* \[info\] tips over\n$/);
        expect(fs.readFileSync(`${logFile}.2`, "utf8")).toBe("gen1");
        expect(fs.readFileSync(`${logFile}.3`, "utf8")).toBe("gen2");
        expect(fs.existsSync(`${logFile}.4`)).toBe(false);
        expect(fs.existsSync(logFile)).toBe(false);

        // The counter reset: the next line opens a fresh generation alone.
        dlog("info", "fresh");
        await drained();
        const fresh = fs.readFileSync(logFile, "utf8");
        expect(fresh).toMatch(/^\d{4}-.* \[info\] fresh\n$/);
        // The fresh generation holds none of the lines before it: one break,
        // so every session states itself again in the file written now.
        expect(log.breaks()).toBe(1);
        expect(fs.existsSync(`${logFile}.1`)).toBe(true);
      },
    );
  });

  // Before a caller blocks the loop on the way to a death that may skip the
  // exit event, what is waiting is in the file at once — and only once.
  test("what is waiting is written at once on request, and not again", async () => {
    await withFreshLog(
      () => {},
      async (dlog, logFile, drained, log) => {
        for (let i = 0; i < 50; i++) dlog("info", `breach ${i}`);
        log.writeNow();
        const now = fs.readFileSync(logFile, "utf8");
        expect(now).toContain("[info] breach 49\n");
        await drained();
        const lines = fs.readFileSync(logFile, "utf8").trimEnd().split("\n");
        expect(lines.map((l) => / breach (\d+)$/.exec(l)?.[1])).toEqual(
          Array.from({ length: 50 }, (_, i) => String(i)),
        );
      },
    );
  });

  // A disk that takes nothing costs lines the log says it lost, not memory:
  // past the bound the oldest waiting lines are dropped, the count is in the
  // file ahead of the lines kept, and the newest line is kept.
  test("past what the log holds for the disk, the oldest lines are dropped and counted", async () => {
    await withFreshLog(
      () => {},
      async (dlog, logFile, drained, log) => {
        const line = "x".repeat(1000);
        const sent = Math.ceil((MAX_WAITING_BYTES * 1.5) / line.length);
        // In one turn: no write can land between them.
        for (let i = 0; i < sent; i++) dlog("info", `${i} ${line}`);
        dlog("warn", "death line");
        await drained();
        const logged = fs.readFileSync(logFile, "utf8").trimEnd().split("\n");
        const counted = logged.find((l) => / earlier line\(s\) dropped \(\d+ bytes\): /.test(l));
        const dropped = Number(/ (\d+) earlier line\(s\) dropped/.exec(counted ?? "")?.[1]);
        expect(dropped).toBeGreaterThan(0);
        expect(logged.length - 1 + dropped).toBe(sent + 1);
        // A dropped line is in no file: a break, which a record of what the
        // log said is forgotten by (src/daemon/stated-troubles.ts).
        expect(log.breaks()).toBeGreaterThan(0);
        expect(logged.at(-1)).toMatch(/\[warn\] death line$/);
        // What was kept: the first line, on its way the moment it was logged,
        // and the newest, in order.
        const kept = logged
          .filter((l) => / \[info\] \d+ /.test(l))
          .map((l) => Number(/ \[info\] (\d+) /.exec(l)![1]));
        expect(kept).toEqual([
          0,
          ...Array.from({ length: kept.length - 1 }, (_, i) => sent - kept.length + 1 + i),
        ]);
      },
    );
  });

  // A line logged on the way out, by an exit listener that runs after the
  // log's own, is written as it is logged: no flush will run again.
  test("a line an exit listener logs after the log's own is in the file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-log-exit-late-"));
    try {
      execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          `import { DaemonLog } from ${JSON.stringify(path.resolve("src/daemon/log.ts"))};` +
            `import { systemTimekeeper } from ${JSON.stringify(path.resolve("scripts/lib/system-clock.ts"))};` +
            `const log = new DaemonLog(${JSON.stringify(path.join(dir, "cc-candybar", "daemon.log"))}, systemTimekeeper);` +
            `log.log("info", "first"); await log.drained();` +
            `process.on("exit", () => log.log("warn", "from exit")); process.exit(0);`,
        ],
      );
      const text = fs.readFileSync(path.join(dir, "cc-candybar", "daemon.log"), "utf8");
      expect(text).toMatch(/\[info\] first\n.*\[warn\] from exit\n$/s);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // The death line: whatever a process logs before process.exit is in the
  // file, in order, though the writes are asynchronous.
  test("every line logged before process.exit is in the file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-log-exit-"));
    try {
      const lines = 2000;
      execFileSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          `import { DaemonLog } from ${JSON.stringify(path.resolve("src/daemon/log.ts"))};` +
            `import { systemTimekeeper } from ${JSON.stringify(path.resolve("scripts/lib/system-clock.ts"))};` +
            `const log = new DaemonLog(${JSON.stringify(path.join(dir, "cc-candybar", "daemon.log"))}, systemTimekeeper);` +
            `for (let i = 0; i < ${lines}; i++) log.log("info", "line " + i + " " + "x".repeat(200));` +
            `log.log("warn", "death line"); process.exit(0);`,
        ],
      );
      const text = fs.readFileSync(
        path.join(dir, "cc-candybar", "daemon.log"),
        "utf8",
      );
      const logged = text.trimEnd().split("\n");
      expect(logged).toHaveLength(lines + 1);
      expect(logged.slice(0, -1).map((l) => / line (\d+) /.exec(l)?.[1])).toEqual(
        Array.from({ length: lines }, (_, i) => String(i)),
      );
      expect(logged.at(-1)).toMatch(/\[warn\] death line$/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// A log that is done with holds nothing a process that builds many would
// accumulate: its exit listener and its descriptor.
describe("a disposed DaemonLog", () => {
  test("a line logged after still reaches the file, and registers no exit listener", async () => {
    await withFreshLog(
      () => {},
      async (dlog, logFile, drained, log) => {
        const before = process.listenerCount("exit");
        log.dispose();
        dlog("info", "after");
        await drained();
        expect(fs.readFileSync(logFile, "utf8")).toMatch(/\[info\] after\n$/);
        expect(process.listenerCount("exit")).toBe(before);
      },
    );
  });

  test("a flush under way when it is disposed ends the descriptor it opens", async () => {
    // Every open in the worker passes this spy, so only the log file's own
    // opens are counted: another file opening meanwhile is not the flush's.
    const opened: Array<{ file: unknown; fd: number }> = [];
    const realOpen = fs.open;
    const openSpy = jest
      .spyOn(fs, "open")
      .mockImplementation(((...args: unknown[]) => {
        const cb = args.at(-1) as (err: Error | null, fd: number) => void;
        (realOpen as (...a: unknown[]) => void)(
          ...args.slice(0, -1),
          (err: Error | null, fd: number) => {
            if (err === null) opened.push({ file: args[0], fd });
            cb(err, fd);
          },
        );
      }) as typeof fs.open);
    const closeSpy = jest.spyOn(fs, "closeSync");
    try {
      await withFreshLog(
        () => {},
        async (dlog, logFile, drained, log) => {
          dlog("info", "mid-flush");
          log.dispose();
          await drained();
          const own = opened.filter((o) => o.file === logFile);
          expect(own).toHaveLength(1);
          expect(closeSpy).toHaveBeenCalledWith(own[0]!.fd);
        },
      );
    } finally {
      openSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });
});
