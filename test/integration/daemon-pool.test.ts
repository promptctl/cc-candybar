import { spawn } from "node:child_process";
import { processLauncher, processProbe } from "../helpers/host";
import fs from "node:fs";
import path from "node:path";

import { createDaemonPool, type DaemonPool } from "../helpers/daemon-pool";
import { spawnTestDaemon } from "../helpers/spawn-test-daemon";
import {
  eventually,
  testAnswer,
  testDir,
  untilTestEnds,
} from "../helpers/test-end";
import { type DaemonProcess } from "../../scripts/lib/daemon/process";
import { throughout } from "../../scripts/lib/until";

// [LAW:verifiable-goals] Pins the shared-pool primitive's core contract in
// isolation — no real cc-candybar daemon spawns, so this stays fast — mirroring
// the arbitrateSocket pure-fold test style: full input-space coverage of the
// mechanism the fork-bomb epic (brandon-daemon-lifecycle-gad.1) needs to hold.

// A pool directory, removed at the end of whatever made it.
const tmpPoolDir = (): string => testDir("cc-candybar-pool-test-");

// A slot, waited for until the test ends.
const slotOf = (pool: DaemonPool) =>
  untilTestEnds(
    (ended) => pool.acquire({ until: ended, retryIntervalMs: 50 }),
    "a daemon pool slot",
  );

// A nonwaiting probe examines each slot once.
const passOver = (pool: DaemonPool) => pool.acquire({ until: "one pass" });

describe("daemon pool", () => {
  test("acquires up to `size` slots concurrently, then blocks", async () => {
    const pool = createDaemonPool(tmpPoolDir(), 2, processProbe);
    const a = await passOver(pool);
    const b = await passOver(pool);
    // Both live (this process's own pid), so the pool is genuinely full — a
    // third acquire must not proceed until one is released.
    await expect(passOver(pool)).rejects.toThrow(/no free slot/);
    a.release();
    b.release();
  });

  test("releasing a slot unblocks a pending acquire", async () => {
    const contended = Promise.withResolvers<void>();
    const pool = createDaemonPool(tmpPoolDir(), 1, {
      ...processProbe,
      alive: (pid) => {
        contended.resolve();
        return processProbe.alive(pid);
      },
    });
    const a = await passOver(pool);
    const pending = slotOf(pool);
    await testAnswer(
      contended.promise,
      "the second acquisition to observe the occupied slot",
    );
    a.release();
    const b = await pending;
    b.release();
  });

  test("an owner ending during its identity lookup cannot later claim a slot", async () => {
    const entered = Promise.withResolvers<void>();
    const read =
      Promise.withResolvers<
        Awaited<ReturnType<typeof processProbe.startTime>>
      >();
    const dir = tmpPoolDir();
    const pool = createDaemonPool(dir, 1, {
      ...processProbe,
      startTime: () => {
        entered.resolve();
        return read.promise;
      },
    });
    const end = new AbortController();
    const waiting = pool.acquire({ until: end.signal });
    await entered.promise;
    end.abort(new Error("owner ended"));
    await expect(waiting).rejects.toThrow(/no free slot.*owner ended/);
    read.resolve({ kind: "start", token: "test" });
    await read.promise;
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  // [LAW:behavior-not-structure] The reclaim path is what stops a single
  // crashed test daemon from permanently consuming a slot. Uses a REAL dead
  // pid (spawned, killed, awaited) rather than a fabricated number — a
  // fabricated pid risks colliding with a live unrelated process on the host,
  // which would make this test non-deterministic.
  test("reclaims a slot whose recorded owner is dead", async () => {
    // Kept alive briefly so its start-time can actually be read before it
    // exits — a null startTime (as if unfingerprinted) would make isSlotLive
    // fall back to bare kill(pid,0), which a recycled pid could satisfy
    // while the acquire waits on a host with aggressive pid reuse
    // (low pid_max containers) and flake this test. Recording the real
    // fingerprint exercises the same start-time-mismatch path production
    // code relies on to distinguish a recycled pid from the true owner.
    const dead = spawn(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      stdio: "ignore",
    });
    const deadPid = dead.pid!;
    const startTimeRead = await processProbe.startTime(deadPid);
    const deadStartTime =
      startTimeRead.kind === "start" ? startTimeRead.token : null;
    dead.kill("SIGKILL");
    await new Promise<void>((resolve) => dead.once("exit", () => resolve()));

    const pool = createDaemonPool(tmpPoolDir(), 1, processProbe);
    // Plant a stale slot file directly, as if a prior (now-dead) process held it.
    fs.mkdirSync(pool.dir, { recursive: true });
    fs.writeFileSync(
      path.join(pool.dir, "slot-0.json"),
      JSON.stringify({ pid: deadPid, startTime: deadStartTime }),
    );

    const slot = await slotOf(pool);
    slot.release();
  });

  test("release is a no-op if the slot was already reclaimed by someone else", async () => {
    const pool = createDaemonPool(tmpPoolDir(), 1, processProbe);
    const a = await passOver(pool);
    // Simulate another process reclaiming this slot after we lost ownership
    // some other way (e.g. a sweep) — release() must not blow away the new
    // owner's record.
    fs.writeFileSync(
      path.join(pool.dir, "slot-0.json"),
      JSON.stringify({ pid: 999999, startTime: null }),
    );
    a.release();
    expect(
      JSON.parse(fs.readFileSync(path.join(pool.dir, "slot-0.json"), "utf8")),
    ).toEqual({ pid: 999999, startTime: null });
  });

  test("sweepStale removes only dead-owner slots, never live ones", async () => {
    const dead = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    await new Promise<void>((resolve) => dead.once("exit", () => resolve()));
    const deadPid = dead.pid!;

    const pool = createDaemonPool(tmpPoolDir(), 2, processProbe);
    fs.mkdirSync(pool.dir, { recursive: true });
    fs.writeFileSync(
      path.join(pool.dir, "slot-0.json"),
      JSON.stringify({ pid: deadPid, startTime: null }),
    );
    fs.writeFileSync(
      path.join(pool.dir, "slot-1.json"),
      JSON.stringify({ pid: process.pid, startTime: null }),
    );

    await pool.sweepStale();

    expect(fs.existsSync(path.join(pool.dir, "slot-0.json"))).toBe(false);
    expect(fs.existsSync(path.join(pool.dir, "slot-1.json"))).toBe(true);
  });
});

// [LAW:verifiable-goals] The ceiling holds at the spawn: a process the pool has
// no slot for never starts. What that needs is a process and a slot, not a
// daemon, so each spawn runs a `/bin/sh -c` stand-in that leaves a marker and
// sleeps.
// Pinned to an isolated size-2 pool, so it never contends with the suite's spawns.
describe("the pool holds a spawn to its ceiling", () => {
  test("a 3rd spawn starts nothing until a slot frees, on a pool sized 2", async () => {
    const pool = createDaemonPool(tmpPoolDir(), 2, processProbe);
    const markers = tmpPoolDir();
    const marker = (n: number): string => path.join(markers, `started-${n}`);
    const standIn = (n: number): Promise<DaemonProcess> =>
      spawnTestDaemon(process.env, pool, () => ({
        bin: "/bin/sh",
        args: ["-c", `: > ${JSON.stringify(marker(n))}; exec sleep 60`],
      }));
    const started = (n: number) => (): boolean => fs.existsSync(marker(n));

    let third: Promise<DaemonProcess> | undefined;
    try {
      const first = await standIn(1);
      await standIn(2);
      await eventually(started(1), "the 1st stand-in starting");
      await eventually(started(2), "the 2nd stand-in starting");

      third = standIn(3);
      // Freed whether or not the wait passed: `third` settles only once a slot
      // does, and the `finally` below waits on it.
      await throughout(
        () => !started(3)(),
        "the 3rd stand-in staying unstarted",
        800,
      ).finally(() => first.stop());
      await eventually(
        started(3),
        "the 3rd stand-in starting once a slot freed",
      );
    } finally {
      // Settled, not awaited: a third that fails is named by the wait above,
      // and one that starts registers its stop before the test's end begins.
      await Promise.allSettled([third]);
    }
  });

  // [LAW:single-enforcer] A process that is alive counts against the ceiling,
  // stopped or not: its exit is what frees its slot, and a signal that leaves it
  // alive does not.
  test("a spawn holds its slot across signals that leave it alive, and frees it on exit", async () => {
    const pool = createDaemonPool(tmpPoolDir(), 1, processProbe);
    const proc = await spawnTestDaemon(process.env, pool, () => ({
      bin: "/bin/sh",
      args: ["-c", "exec sleep 60"],
    }));
    proc.signalDaemon("SIGSTOP");
    proc.signalDaemon("SIGCONT");
    await expect(passOver(pool)).rejects.toThrow(/no free slot/);
    await proc.stop();
    (await passOver(pool)).release();
  });

  // [LAW:no-ambient-temporal-coupling] Once its exit is seen, the pid a
  // spawn had is free for the kernel to reuse, so a teardown's signal after
  // that must go nowhere.
  test("a signal after the exit is seen reaches no process", async () => {
    const proc = await spawnTestDaemon(
      process.env,
      createDaemonPool(tmpPoolDir(), 1, processProbe),
      () => ({ bin: "/bin/sh", args: ["-c", "exec sleep 60"] }),
    );
    await proc.stop();
    const kill = jest.spyOn(process, "kill");
    try {
      proc.signalDaemon("SIGKILL");
      await proc.stop("SIGTERM");
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
  });

  // [LAW:no-silent-failure] A process that outlives the signal it was stopped
  // with is killed, and the stop fails naming that signal. The stand-in
  // ignores SIGTERM, and sleep inherits the ignore across its exec.
  test("a stop whose signal does not take kills the process and says which signal", async () => {
    const ready = path.join(tmpPoolDir(), "ignoring");
    const proc = await spawnTestDaemon(
      process.env,
      createDaemonPool(tmpPoolDir(), 1, processProbe),
      () => ({
        bin: "/bin/sh",
        args: [
          "-c",
          `trap '' TERM; : > ${JSON.stringify(ready)}; exec sleep 60`,
        ],
      }),
    );
    await eventually(
      () => fs.existsSync(ready),
      "the stand-in ignoring SIGTERM",
    );
    await expect(proc.stop("SIGTERM")).rejects.toThrow(
      /still running \d+ ms after SIGTERM, so it was killed with SIGKILL/,
    );
    expect(proc.child.signalCode).toBe("SIGKILL");
  }, 15_000);
});

describe("a spawned process's stderr", () => {
  // The shell exits first and its background job writes after it, so a tail
  // taken at the exit misses what the process said.
  test("the tail holds what arrives after the exit", async () => {
    const proc = await spawnTestDaemon(
      process.env,
      createDaemonPool(tmpPoolDir(), 1, processProbe),
      () => ({
        bin: "/bin/sh",
        args: ["-c", "(sleep 0.2; echo why >&2) & exit 1"],
      }),
    );
    await expect(proc.stderrTail).resolves.toContain("why");
  });
});
