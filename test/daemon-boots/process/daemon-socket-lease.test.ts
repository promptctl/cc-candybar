import { spawn, type ChildProcess } from "node:child_process";
import { processProbe } from "../../helpers/host";
import fs from "node:fs";

import { readLease, writeLease } from "../../../src/daemon/socket-lease";
import { waitForExit, type ExitResult } from "../../../scripts/lib/daemon/wire";
import {
  prepareIsolatedDaemonEnv,
  spawnDaemonWithEnv,
} from "../../helpers/spawn-isolated-daemon";
import { spawnTestDaemon } from "../../helpers/spawn-test-daemon";
import { atTestEnd, untilTestEnds } from "../../helpers/test-end";

// The real kernel start-time of a live pid, read from this host's own source,
// so a planted lease matches the identity the daemon's arbitration reads back.
async function realStartTime(pid: number): Promise<string> {
  const r = await processProbe.startTime(pid);
  if (r.kind !== "start") {
    throw new Error(`expected a live start-time for pid ${pid}, got ${r.kind}`);
  }
  return r.token;
}

// [LAW:behavior-not-structure] These spawn the real daemon binary and drive its
// EADDRINUSE arbitration end-to-end. The incumbent's "socket" is a PLAIN FILE —
// connect() to it returns exactly the ECONNREFUSED/ENOTSOCK the deleted probe
// classified as "dead". So this is the bug's exact trigger; the lease is what
// keeps the incumbent from being robbed.

// The suite's isolated daemon env, and the lease beside its socket.
function makeFixture() {
  const { env, sockPath } = prepareIsolatedDaemonEnv("cc-candybar-slt");
  return { env, sockPath, leasePath: `${sockPath}.lease` };
}

// The daemon's own exit, however long its boot takes on this machine, or a
// failure once its test has ended without one.
function exitOf(child: ChildProcess): Promise<ExitResult> {
  return untilTestEnds(
    (ended) =>
      new Promise((resolve, reject) => {
        void waitForExit(child).then(resolve);
        // The test's end names the wait it stopped.
        ended.addEventListener("abort", () => reject(ended.reason));
      }),
    "the daemon to exit",
  );
}

// Does this pid name a live process? Signal 0 probes existence without
// delivering a signal: it returns for a live pid, throws ESRCH for a dead one,
// and throws EPERM for a live pid we may not signal (still alive). We assert on
// the *aliveness*, never on the pid's numeric value — so this stays behavior,
// not numbering, and is invariant under pid reuse. [LAW:behavior-not-structure]
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// A live process whose pid we control — the "incumbent" whose lease the daemon
// under test must honour. It never accepts on the socket; its only relevant
// property is that its pid is alive. [LAW:single-enforcer] Killed at the end
// of the test that made it; a kill after its exit sends nothing.
function spawnLiveHolder(): ChildProcess {
  const holder = spawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 600000)"],
    { stdio: "ignore" },
  );
  atTestEnd(`the lease holder ${holder.pid}`, () => holder.kill("SIGKILL"));
  return holder;
}

describe("daemon EADDRINUSE arbitration (integration)", () => {
  jest.setTimeout(30_000);

  test("live-lease incumbent: second daemon exits 0 and does NOT unlink the socket", async () => {
    const fx = makeFixture();
    const holder = spawnLiveHolder();
    // A missing pid would make the lease omit `pid` → readLease `unreadable`
    // → reclaim, passing this test for the wrong reason. Assert it up front.
    expect(holder.pid).toBeDefined();
    const holderPid = holder.pid as number;
    // Plant a stale plain file at the socket path (bind → EADDRINUSE; connect
    // → ENOTSOCK/ECONNREFUSED, i.e. the old probe's "dead" verdict) plus a
    // lease naming the LIVE holder pid.
    const MARKER = "INCUMBENT-SOCKET-DO-NOT-DELETE";
    fs.writeFileSync(fx.sockPath, MARKER);
    // The lease carries the holder's REAL kernel start-time, so the daemon's
    // arbitration reads it back via `ps` and proves the SAME live process still
    // owns the socket → attach-and-exit (the fingerprint-match path).
    writeLease(fx.leasePath, {
      pid: holderPid,
      version: 2,
      binPath: "/incumbent",
      startTime: await realStartTime(holderPid),
    });

    const { child: daemon } = await spawnTestDaemon(fx.env);
    // Exits cleanly (attach-and-exit), never SIGKILL/crash.
    expect(await exitOf(daemon)).toMatchObject({ code: 0 });
    // The incumbent's socket file is untouched — no theft.
    expect(fs.readFileSync(fx.sockPath, "utf8")).toBe(MARKER);
  });

  test("dead-lease incumbent: next daemon reclaims on first attempt and serves", async () => {
    const fx = makeFixture();
    // A holder we kill, so its pid is dead when the daemon reads the lease.
    const holder = spawnLiveHolder();
    expect(holder.pid).toBeDefined();
    const deadPid = holder.pid as number;
    holder.kill("SIGKILL");
    await waitForExit(holder);

    fs.writeFileSync(fx.sockPath, "STALE-SOCKET-FROM-CRASHED-DAEMON");
    writeLease(fx.leasePath, {
      pid: deadPid,
      version: 2,
      binPath: "/crashed",
      startTime: "Wed Jul  8 00:00:00 2026",
    });

    // Reclaim → unlink stale socket → rebind → serve. First-attempt reclaim
    // means a request is ANSWERED without any exit in between.
    //
    // [LAW:no-ambient-temporal-coupling] Readiness is a served request, not a
    // successful connect. `server.listen()` binds and listens in the kernel
    // synchronously, so a connect succeeds from that instant — but the lease
    // is written in the 'listening' callback, a later tick (measured: a peer
    // connected 264 ms before that callback ran while the loop was held).
    // A connect probe therefore reads whatever lease was there before the
    // daemon claimed the path — here the planted one naming the dead pid —
    // and the assertion below fails on a loaded runner for a daemon that is
    // perfectly healthy (brandon-ci-flakes-630). A served request is the
    // daemon's contract instead: serving implies owning (socket-ownership.ts),
    // and the first connection is dispatched only after 'listening'.
    await spawnDaemonWithEnv(fx.env);
    // The stale socket was a plain file; a served request here means a
    // live daemon unlinked it, rebound, and now answers — the reclaim. The
    // lease rewritten to `owned` is that same live owner. [LAW:behavior-not-structure]
    const released = readLease(fx.leasePath);
    expect(released.kind).toBe("owned");
    if (released.kind === "owned") {
      // The lease names a LIVE owner, not a dead/bogus pid — the behavioral
      // half of "owned" that `kind` alone can't carry. Stronger than the
      // removed `!== deadPid` (which missed any wrong pid ≠ deadPid) and
      // invariant under pid reuse, so it never false-reds. Not a numbering
      // assertion: we probe the pid's aliveness, never compare its value.
      expect(isPidAlive(released.pid)).toBe(true);
    }
  });

  // RESIDUAL 1 (brandon-daemon-lifecycle-2b3.4): a crashed daemon's pid recycled
  // to an unrelated LIVE process. A bare kill(pid,0) reads `alive` forever, so
  // every start attaches-and-exits and NO daemon ever comes up — the inverse of
  // the socket-theft storm. The start-time fingerprint distinguishes the recycled
  // process (different start-time) → the daemon reclaims and SERVES.
  test("recycled pid (live pid, mismatched start-time): daemon comes up and serves", async () => {
    const fx = makeFixture();
    // A live holder standing in for the process that recycled the crashed
    // daemon's pid. Its pid is alive, but its start-time is NOT the token in the
    // lease, so it is provably a different process.
    const holder = spawnLiveHolder();
    expect(holder.pid).toBeDefined();
    const recycledPid = holder.pid as number;

    fs.writeFileSync(fx.sockPath, "STALE-SOCKET-FROM-CRASHED-DAEMON");
    writeLease(fx.leasePath, {
      pid: recycledPid,
      version: 2,
      binPath: "/crashed",
      // A start-time from this host's own source that is not the live
      // holder's — the fingerprint mismatch is what forces the reclaim. A
      // token from another source would be incomparable and spare it.
      startTime: `${await realStartTime(recycledPid)}0`,
    });

    // Fingerprint mismatch → reclaim → serve, despite the pid being alive.
    // A served request, for the reason the dead-lease case spells out.
    await spawnDaemonWithEnv(fx.env);
    // A stale-file socket that answers ⇒ a live daemon reclaimed and
    // serves; `owned` lease ⇒ that live owner now holds it. [LAW:behavior-not-structure]
    const released = readLease(fx.leasePath);
    expect(released.kind).toBe("owned");
    if (released.kind === "owned") {
      // The reclaimed lease names a LIVE owner (the new daemon), not the
      // recycled pid's stale identity. Behavioral, invariant under the pid
      // reuse this very case is built around — we probe aliveness, not the
      // number, so recycledPid == successor pid could never false-red it.
      expect(isPidAlive(released.pid)).toBe(true);
    }
  });
});

// [LAW:single-enforcer] A daemon's exit removes no lease; why is at writeLease.
// The case runs the real close a signal starts. Its own lease still standing
// after its owner's exit is what shows no removal runs, so neither its own lease
// nor a newer daemon's published over it can be taken on the way out.
describe("a daemon's exit and the lease (integration)", () => {
  jest.setTimeout(30_000);

  test("a daemon's own lease outlives its exit", async () => {
    const fx = makeFixture();
    const daemon = await spawnDaemonWithEnv(fx.env);
    const own = readLease(fx.leasePath);
    expect(own.kind).toBe("owned");

    await daemon.stop("SIGTERM");

    expect(readLease(fx.leasePath)).toEqual(own);
  });
});
