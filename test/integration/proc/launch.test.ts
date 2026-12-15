import { span } from "../../../src/proc/launcher";
import { PROCESS_MAIN } from "../../helpers/process-main";
import { execFileSync } from "node:child_process";
import { getEventListeners } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { systemLauncher } from "../../../src/proc/system-launcher";
import {
  MAX_CAPTURED_BYTES,
  type LaunchScope,
  type TestableLauncher,
} from "../../../src/proc/launch";
import {
  OWNER_CONTEXT,
  type LaunchCategory,
  type Launcher,
} from "../../../src/proc/launcher.js";
import type { LaunchStatsHandle } from "../../../src/proc/stats-handle";
import { eventually, testChanges } from "../../helpers/test-end";
import { systemTimekeeper } from "../../../scripts/lib/system-clock";
import { heldGrandchild } from "../../helpers/held-grandchild";
import { processProbe } from "../../helpers/host";

function makeSpyHandle(): {
  handle: LaunchStatsHandle;
  starts: LaunchCategory[];
  ends: Array<{ category: LaunchCategory; durationMs: number }>;
  refused: LaunchCategory[];
} {
  const starts: LaunchCategory[] = [];
  const ends: Array<{ category: LaunchCategory; durationMs: number }> = [];
  const refused: LaunchCategory[] = [];
  return {
    handle: {
      onStart: (c) => starts.push(c),
      onEnd: (c, d) => ends.push({ category: c, durationMs: d }),
      onRefused: (c) => refused.push(c),
      onDrainOpen: () => {},
      onDrainClose: () => {},
      onDrainRead: () => {},
      onPipeError: () => {},
    },
    starts,
    ends,
    refused,
  };
}

// The signals the launcher sends a child's process group, in the order it
// sends them. The launcher's OS seam is process.kill on the negated pid
// (signalGroup); the signal-refused test below stands at the same seam. A
// pass-through spy records the launcher's own promise — SIGTERM first, SIGKILL
// only after the grace — independent of which signal the scheduler let the
// child die of.
function recordGroupSignals() {
  const signals = testChanges();
  const sent: string[] = [];
  const realKill = process.kill.bind(process);
  const spy = jest.spyOn(process, "kill").mockImplementation((pid, sig) => {
    if (typeof pid === "number" && pid < 0 && typeof sig === "string") {
      sent.push(sig);
      signals.notify();
    }
    return realKill(pid, sig);
  });
  return { sent, signals, restore: () => spy.mockRestore() };
}

// A node child that ignores SIGTERM, provably: it writes `marker` only after
// its handler is installed, so a test that awaits the marker and THEN asks for
// termination cannot race the handler — the child can die of nothing but the
// escalation's SIGKILL.
function ignoringChild(marker: string): { bin: string; args: string[] } {
  return {
    bin: process.execPath,
    args: [
      "-e",
      "process.on('SIGTERM', () => {});" +
        ` require('fs').writeFileSync(${JSON.stringify(marker)}, '');` +
        " setInterval(() => {}, 1000);",
    ],
  };
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-launch-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

// The launcher a case launches through. `ending` closes it, so no case leaves
// a lifeline behind it.
let launcher: TestableLauncher;
let ending: AbortController;
const scopes: Array<{ owner: AbortController; launcher: TestableLauncher }> =
  [];
const scoped = (
  scope: Partial<Pick<LaunchScope, "stats" | "observeWarnings">>,
  owner = ending,
): void => {
  launcher = systemLauncher(
    { ...PROCESS_MAIN, inherited: process.env, signal: owner.signal, ...scope },
    systemTimekeeper,
  );
  scopes.push({ owner, launcher });
};
const launch: Launcher["launch"] = (opts) => launcher.launch(opts);
const launchDetachedSync: Launcher["launchDetachedSync"] = (opts) =>
  launcher.launchDetachedSync(opts);
const launchJobSync: Launcher["launchJobSync"] = (opts, files) =>
  launcher.launchJobSync(opts, files);
// The lifeline's warning stands whatever the instant.
const lifelineWarning = () => launcher.standing();
const lifeline = () => launcher.__lifelineForTest();

beforeEach(() => {
  ending = new AbortController();
  scoped({});
});

afterEach(async () => {
  const owned = scopes.splice(0);
  for (const { owner } of owned) owner.abort();
  for (const { launcher } of owned) {
    // EPERM cases keep the refused child running until the test releases it.
    // Wait for its OS exit to reach the launcher before ending this case.
    await eventually(
      async () => (await launcher.settled()).unreaped.length === 0,
      "the case's launcher to reap its last child",
    );
  }
});

describe("launch (async)", () => {
  // [LAW:no-silent-failure] A working directory the spawn cannot enter is
  // classified, whatever stops it: its reason is the directory's, and the
  // launch resolves with it rather than throwing out of the classification.
  it("names a working directory it cannot enter, or one that is not a directory, as the reason it did not start", async () => {
    const locked = path.join(scratch, "locked");
    fs.mkdirSync(path.join(locked, "inside"), { recursive: true });
    const file = path.join(scratch, "plain-file");
    fs.writeFileSync(file, "");
    fs.chmodSync(locked, 0o000);
    try {
      const inside = path.join(locked, "inside");
      expect(
        await launch({ ...OWNER_CONTEXT, cwd: inside, bin: "/bin/echo", args: [], category: "user-shell" }),
      ).toMatchObject({
        ok: false,
        reason: "spawn-error",
        failure: { kind: "directory-denied", dir: inside, code: "EACCES" },
        error: `working directory cannot be entered (EACCES): ${inside}`,
      });
      expect(
        await launch({ ...OWNER_CONTEXT, cwd: file, bin: "/bin/echo", args: [], category: "user-shell" }),
      ).toMatchObject({
        ok: false,
        reason: "spawn-error",
        failure: { kind: "no-directory", dir: file, problem: "is not a directory" },
      });
    } finally {
      fs.chmodSync(locked, 0o755);
    }
  });

  it("captures stdout from a zero-exit binary", async () => {
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["hi"],
      category: "user-shell",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.stdout.trim()).toBe("hi");
      expect(r.exitCode).toBe(0);
    }
  });

  it("keeps a character whose bytes cross two reads whole", async () => {
    const write = (bytes: string) =>
      `process.stdout.write(${bytes}); process.stderr.write(${bytes});`;
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: process.execPath,
      args: [
        "-e",
        `const euro = Buffer.from("€");` +
          write("euro.subarray(0, 1)") +
          `setTimeout(() => { ${write("euro.subarray(1)")} }, 200);`,
      ],
      category: "user-shell",
    });
    expect(r).toMatchObject({ ok: true, stdout: "€", stderr: "€" });
  });

  it("is a failure when a stream fails to read mid-run, never a truncated ok", async () => {
    // The OS seam: the launcher's own spawn, whose stdout the test fails once
    // the child is running.
    const cp =
      require("node:child_process") as typeof import("node:child_process");
    const realSpawn = cp.spawn;
    const spy = jest.spyOn(cp, "spawn").mockImplementation(((
      ...args: Parameters<typeof cp.spawn>
    ) => {
      const child = realSpawn(...args);
      child.stdout?.once("data", () =>
        child.stdout?.destroy(new Error("EIO: i/o error, read")),
      );
      return child;
    }) as typeof cp.spawn);
    try {
      const r = await launch({
        ...OWNER_CONTEXT,
        bin: process.execPath,
        args: ["-e", "process.stdout.write('x'); setInterval(() => {}, 1000);"],
        category: "user-shell",
      });
      expect(r).toMatchObject({
        ok: false,
        reason: "pipe-error",
        error: "a pipe failed to read: EIO: i/o error, read",
      });
    } finally {
      spy.mockRestore();
    }
  });

  describe.each(["stdout", "stderr"] as const)(
    "a child writing without end to %s",
    (stream) => {
      it("is ended at the bound: output-limit, the first MAX_CAPTURED_BYTES kept, the child gone", async () => {
        const pidFile = path.join(scratch, `endless-${stream}`);
        const r = await launch({
          ...OWNER_CONTEXT,
          bin: process.execPath,
          args: [
            "-e",
            `require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));` +
              `const chunk = Buffer.alloc(1 << 20, 97);` +
              `setInterval(() => process.${stream}.write(chunk), 0);`,
          ],
          category: "user-shell",
        });
        expect(r).toMatchObject({ ok: false, reason: "output-limit" });
        expect((r as { error?: string }).error).toContain(
          String(MAX_CAPTURED_BYTES),
        );
        expect(r[stream]).toBe("a".repeat(MAX_CAPTURED_BYTES));
        const pid = Number(fs.readFileSync(pidFile, "utf8"));
        await eventually(() => !processProbe.alive(pid), "the endless writer's end");
      });
    },
  );

  it("keeps no byte past the bound from what a child writes before its end lands", async () => {
    // The child ignores SIGTERM, so chunks past the first overflow keep coming
    // through the kill grace.
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: process.execPath,
      args: [
        "-e",
        `process.on("SIGTERM", () => {});` +
          `process.stdout.write(Buffer.alloc(${MAX_CAPTURED_BYTES} - 10, 97));` +
          `process.stdout.write(Buffer.alloc(20, 97));` +
          `setInterval(() => process.stdout.write(Buffer.alloc(65536, 98)), 0);`,
      ],
      category: "user-shell",
    });
    expect(r).toMatchObject({ ok: false, reason: "output-limit" });
    expect(r.stdout).toBe("a".repeat(MAX_CAPTURED_BYTES));
  }, 30_000);

  it("keeps a child whose output is exactly the bound ok, and ends one that exits past it", async () => {
    const write = (bytes: number) => ({
      ...OWNER_CONTEXT,
      bin: process.execPath,
      args: ["-e", `process.stdout.write(Buffer.alloc(${bytes}, 97));`],
      category: "user-shell" as const,
    });
    const at = await launch(write(MAX_CAPTURED_BYTES));
    expect(at).toMatchObject({ ok: true });
    expect(at.stdout.length).toBe(MAX_CAPTURED_BYTES);
    const past = await launch(write(MAX_CAPTURED_BYTES + 1));
    expect(past).toMatchObject({ ok: false, reason: "output-limit" });
    expect(past.stdout.length).toBe(MAX_CAPTURED_BYTES);
  });

  it("reports non-zero exits as data, not throws", async () => {
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", "exit 7"],
      category: "user-shell",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("non-zero");
      expect(r.exitCode).toBe(7);
    }
  });

  it("reports spawn-error for a nonexistent binary", async () => {
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "/nonexistent/binary-x9k7", args: [],
      category: "user-shell",
    });
    expect(r.ok).toBe(false);
  });

  it("kills the child on timeout: the outcome is the timeout, and SIGTERM is sent first", async () => {
    // [LAW:behavior-not-structure] The signal that ended a child which dies on
    // SIGTERM is a fact about scheduler latency against the 250 ms grace, not
    // about the launcher: a runner that starves `sh` past the grace sees
    // SIGKILL, correctly (brandon-ci-flakes-630 saw exactly that). What the
    // launcher promises is the outcome — `timeout` — and the ORDER it signals
    // in, which the seam records whatever the latency.
    const { sent, restore } = recordGroupSignals();
    try {
      const r = await launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sh",
        args: ["-c", "sleep 5"],
        timeoutMs: span(50),
        category: "user-shell",
      });
      expect(r).toMatchObject({ ok: false, reason: "timeout" });
      expect(sent[0]).toBe("SIGTERM");
    } finally {
      restore();
    }
  });

  it("escalates to SIGKILL and waits for death when the child ignores SIGTERM", async () => {
    // A single process (no child to orphan) that ignores SIGTERM, so a bare
    // SIGTERM leaves it running and the launcher must escalate to SIGKILL. The
    // promise must still resolve (not hang) and only after the child is reaped
    // — proving termination upholds the "no helper outlives its frame"
    // invariant. [LAW:no-ambient-temporal-coupling] The termination is asked
    // for only once the marker proves the handler is installed, so the child
    // can die of nothing but the escalation — no timeout budget stands in for
    // "node has booted by now". The abort trigger is used because it is the
    // one the test can time; the timeout trigger reaches the same escalation
    // (one termination per child), and its own outcome is pinned above.
    const marker = path.join(scratch, "armed");
    const controller = new AbortController();
    const { sent, restore } = recordGroupSignals();
    try {
      const pending = launch({
        ...OWNER_CONTEXT,
        ...ignoringChild(marker),
        category: "user-shell",
        signal: controller.signal,
      });
      await eventually(() => fs.existsSync(marker), "the child's SIGTERM handler");
      controller.abort();
      const r = await pending;
      expect(r).toMatchObject({
        ok: false,
        reason: "aborted",
        signal: "SIGKILL",
      });
      expect(sent).toEqual(["SIGTERM", "SIGKILL"]);
    } finally {
      restore();
    }
  });

  it('aborting the signal terminates the child\'s whole group and reports "aborted" once it is reaped', async () => {
    await using child = await heldGrandchild();
    const controller = new AbortController();
    const pending = launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", child.command],
      category: "user-shell",
      signal: controller.signal,
    });
    await child.started();
    controller.abort();
    const r = await pending;
    // The outcome, not the ending signal: see the timeout test above.
    expect(r).toMatchObject({ ok: false, reason: "aborted" });
    await child.ended();
  });

  it("with both triggers armed, the timeout that fired first owns the cause; a later abort is inert", async () => {
    // One termination per child: the reason stays "timeout". The abort is
    // issued once the seam has recorded the timeout's SIGTERM — the named
    // condition for "the timeout fired first" — not at a wall-clock offset
    // guessed to land inside the grace window.
    const controller = new AbortController();
    const { sent, signals, restore } = recordGroupSignals();
    try {
      const pending = launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sh",
        args: ["-c", "sleep 5"],
        timeoutMs: span(50),
        category: "user-shell",
        signal: controller.signal,
      });
      await signals.waitFor(() => sent.includes("SIGTERM"), "the timeout's SIGTERM");
      controller.abort();
      expect(await pending).toMatchObject({ ok: false, reason: "timeout" });
    } finally {
      restore();
    }
  });

  it("with both triggers armed, an abort under a longer timeout owns the cause and disarms the timer", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const t0 = Date.now();
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", "sleep 5"],
      timeoutMs: span(5000),
      category: "user-shell",
      signal: controller.signal,
    });
    expect(r).toMatchObject({ ok: false, reason: "aborted" });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("a group the launcher cannot signal settles as signal-refused — nothing rejects or escapes a timer", async () => {
    // process.kill refuses the group and its leader (EPERM: a child that
    // changed its real uid). The child ends on its own soon after, so nothing
    // is orphaned.
    const spy = jest.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });
    try {
      const r = await launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sh",
        args: ["-c", "sleep 0.4"],
        timeoutMs: span(50),
        category: "user-shell",
      });
      expect(r).toMatchObject({
        ok: false,
        reason: "signal-refused",
        exitCode: null,
        error: "EPERM",
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("a refused child's later output is drained unread, past a pipe's buffer on both streams", async () => {
    const survived = path.join(scratch, "refused-survived");
    const kill = jest.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });
    const decoded = jest.spyOn(StringDecoder.prototype, "write");
    try {
      const r = await launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sh",
        args: [
          "-c",
          'sleep 0.2; head -c 300000 /dev/zero; head -c 300000 /dev/zero >&2; : > "$1"',
          "sh",
          survived,
        ],
        timeoutMs: span(50),
        category: "user-shell",
      });
      expect(r).toMatchObject({ ok: false, reason: "signal-refused" });
      decoded.mockClear();
      await eventually(
        () => fs.existsSync(survived),
        "the refused child's last write",
      );
      const read = decoded.mock.calls.map(
        ([chunk]) => (chunk as Buffer).length,
      );
      expect(read.reduce((sum, length) => sum + length, 0)).toBeLessThan(
        300_000,
      );
    } finally {
      decoded.mockRestore();
      kill.mockRestore();
    }
  });

  it("a group's EPERM its leader does not back is no refusal", async () => {
    // Darwin's answer for a group of only zombies, or members still exiting.
    const realKill = process.kill.bind(process);
    const spy = jest.spyOn(process, "kill").mockImplementation((pid, sig) => {
      if (typeof pid === "number" && pid < 0) {
        throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      }
      return realKill(pid, sig);
    });
    try {
      const controller = new AbortController();
      const run = launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sh",
        args: ["-c", "sleep 0.1"],
        category: "user-shell",
        signal: controller.signal,
      });
      controller.abort();
      await expect(run).resolves.toMatchObject({
        reason: "aborted",
        exitCode: 0,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("an already-aborted signal spawns nothing", async () => {
    const controller = new AbortController();
    controller.abort();
    const { handle, starts } = makeSpyHandle();
    scoped({ stats: handle });
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", "echo ran"],
      category: "user-shell",
      signal: controller.signal,
    });
    expect(r).toMatchObject({ ok: false, reason: "aborted", stdout: "" });
    expect(starts).toEqual([]);
  });

  it("reports signal (not timeout) when external SIGTERM kills a no-timeout child", async () => {
    // Child kills itself with SIGTERM; no timeout was set, so the close
    // must surface as "signal", not "timeout".
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", "kill -TERM $$; sleep 1"],
      category: "user-shell",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("signal");
      expect(r.signal).toBe("SIGTERM");
    }
  });

  it("pipes stdinInput to the child", async () => {
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/cat", args: [],
      stdinInput: "via stdin",
      category: "user-shell",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.stdout).toBe("via stdin");
    }
  });

  it("keeps stdinInput whole for a descendant that reads it after the child exits", async () => {
    const r = await launch({
      ...OWNER_CONTEXT,
      bin: "sh",
      // dash points a background job's stdin at /dev/null before its own
      // redirections, so the input goes through an fd of its own.
      args: ["-c", "exec 3<&0; (sleep 0.2; wc -c <&3) &"],
      stdinInput: "x".repeat(10 * 1024 * 1024),
      category: "user-shell",
    });
    expect(r).toMatchObject({ ok: true });
    if (r.ok) expect(r.stdout.trim()).toBe(String(10 * 1024 * 1024));
  });

  // A refused signal settles the launch while its child still reads, so the
  // input is still being written at settle.
  const refusingSignals = () =>
    jest.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });
  const meteringDrains = () => {
    const opened: LaunchCategory[] = [];
    const closed: LaunchCategory[] = [];
    const { handle } = makeSpyHandle();
    return {
      handle: {
        ...handle,
        onDrainOpen: (c: LaunchCategory) => opened.push(c),
        onDrainClose: (c: LaunchCategory) => closed.push(c),
      },
      opened,
      closed,
    };
  };

  it("holds and meters input still being written at settle, whole for its reader", async () => {
    await using gate = await heldGrandchild();
    const stop = new AbortController();
    const counted = path.join(scratch, "held-input-count");
    const drains = meteringDrains();
    scoped({ stats: drains.handle });
    const kill = refusingSignals();
    try {
      const pending = launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sh",
        args: ["-c", `${gate.command}; wc -c > "$1"`, "sh", counted],
        stdinInput: "x".repeat(1024 * 1024),
        signal: stop.signal,
        category: "user-shell",
      });
      const read = await gate.started();
      stop.abort();
      expect(await pending).toMatchObject({
        ok: false,
        reason: "signal-refused",
      });
      // stdout, stderr and the input.
      expect(drains.opened).toHaveLength(3);
      read();
      await eventually(
        () => fs.existsSync(counted) && fs.readFileSync(counted, "utf8") !== "",
        "the reader's count",
      );
      expect(fs.readFileSync(counted, "utf8").trim()).toBe(String(1024 * 1024));
      await eventually(
        () => drains.closed.length === drains.opened.length,
        "every held pipe closed",
      );
    } finally {
      kill.mockRestore();
    }
  });

  it("a closed launcher frees the input it holds", async () => {
    await using child = await heldGrandchild();
    const stop = new AbortController();
    const closing = new AbortController();
    const drains = meteringDrains();
    scoped({ stats: drains.handle }, closing);
    const kill = refusingSignals();
    try {
      const pending = launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sh",
        // Holds its input unread, so only the close can free it.
        args: ["-c", child.command],
        stdinInput: "x".repeat(1024 * 1024),
        signal: stop.signal,
        category: "user-shell",
      });
      await child.started();
      stop.abort();
      expect(await pending).toMatchObject({
        ok: false,
        reason: "signal-refused",
      });
      // stdout, stderr and the input.
      const held = drains.opened.length;
      expect(held).toBe(3);
      closing.abort();
      await eventually(
        () => drains.closed.length === held,
        "the held pipes closed with the launcher",
      );
    } finally {
      kill.mockRestore();
    }
  });

  it("calls onStart/onEnd exactly once per launch with the category tag", async () => {
    const { handle, starts, ends } = makeSpyHandle();
    scoped({ stats: handle });
    // A launcher's first launch also starts its lifeline, a spawn of its own.
    await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["up"],
      category: "git",
    });
    starts.length = 0;
    ends.length = 0;
    await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["x"],
      category: "git",
    });
    expect(starts).toEqual(["git"]);
    expect(ends).toHaveLength(1);
    expect(ends[0]?.category).toBe("git");
    expect(ends[0]?.durationMs).toBeGreaterThanOrEqual(0);
  });
});

// [LAW:no-ambient-temporal-coupling] A bound is judged by what the child did,
// never by how long its launcher's loop was away. A loop that comes back past
// the bound runs its timers before it reads its input, so the deadline's turn
// comes ahead of an exit the OS delivered long before it.
describe("a launch whose loop was held past its bound", () => {
  const BOUND_MS = 200;
  // Each case's own timeout, and so where its hold gives up: a blocked thread
  // cannot hear its test end.
  const CASE_TIMEOUT_MS = 30_000;
  const nap = new Int32Array(new SharedArrayBuffer(4));

  // Launches `script` under a shell that first publishes its own pid, then
  // holds the loop in the turn that launched until that child has exited and
  // the bound has passed. The thread blocks, which uses no CPU and gives the
  // loop no turn, so the launcher cannot reap the child: once exited it stays
  // a zombie, and the OS says so through `ps`, which needs no turn either.
  // The hold is timed from the launch arming its bound, on the launch's own
  // clock.
  const launchThenHold = async (name: string, script: string) => {
    const pidFile = path.join(scratch, name);
    // From the check phase timers run next, before any input is read.
    await new Promise((turn) => setImmediate(turn));
    const answer = launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: [
        "-c",
        `echo $$ > "$1.tmp" && mv "$1.tmp" "$1"; ${script}`,
        "sh",
        pidFile,
      ],
      timeoutMs: span(BOUND_MS),
      category: "user-shell",
    });
    const armed = systemTimekeeper.monotonic();
    const heldMs = () => systemTimekeeper.monotonic() - armed;
    const holdUntil = (what: () => string, reached: () => boolean) => {
      while (!reached()) {
        if (heldMs() > CASE_TIMEOUT_MS)
          throw new Error(
            `the loop was held for the case's ${CASE_TIMEOUT_MS} ms and never saw ${what()}`,
          );
        Atomics.wait(nap, 0, 0, 5);
      }
    };
    holdUntil(
      () => "the child publish its pid",
      () => fs.existsSync(pidFile),
    );
    const pid = fs.readFileSync(pidFile, "utf8").trim();
    let state = "";
    holdUntil(
      () => `the child (pid ${pid}) exit: ps last gave its state as "${state}"`,
      () => {
        state = execFileSync("ps", ["-o", "stat=", "-p", pid], {
          encoding: "utf8",
        }).trim();
        return state.startsWith("Z");
      },
    );
    holdUntil(
      () => "the bound pass",
      () => heldMs() > BOUND_MS,
    );
    return { answer };
  };

  it(
    "answers a child that had exited when the held loop came back as ok",
    async () => {
      const { answer } = await launchThenHold("held-exit-0", "exit 0");
      expect(await answer).toEqual({
        ok: true,
        stdout: "",
        stderr: "",
        exitCode: 0,
      });
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "answers a child that had written and exited non-zero when the held loop came back with its own exit code and everything it wrote",
    async () => {
      const { answer } = await launchThenHold(
        "held-exit-7",
        "printf out; exit 7",
      );
      expect(await answer).toEqual({
        ok: false,
        reason: "non-zero",
        stdout: "out",
        stderr: "",
        exitCode: 7,
        signal: null,
      });
    },
    CASE_TIMEOUT_MS,
  );
});

describe("launchDetachedSync", () => {
  it("returns ok synchronously and does not wait for the child", () => {
    const r = launchDetachedSync({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", "sleep 5"],
      category: "daemon-spawn",
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.exitCode).toBeNull();
    }
  });

  it("returns spawn-error synchronously when the binary does not exist", () => {
    const r = launchDetachedSync({
      ...OWNER_CONTEXT,
      bin: "/nonexistent/daemon-x9k7", args: [],
      category: "daemon-spawn",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe("spawn-error");
    }
  });

  it("meters detached launches through the stats handle", () => {
    const { handle, starts, ends } = makeSpyHandle();
    scoped({ stats: handle });
    launchDetachedSync({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", "true"],
      category: "daemon-spawn",
    });
    expect(starts).toEqual(["daemon-spawn"]);
    expect(ends).toHaveLength(1);
    expect(ends[0]?.category).toBe("daemon-spawn");
  });
});

// [LAW:single-enforcer] Per-category rate-limit lives at the launch primitive;
// these tests pin the behavior at that boundary so callers can rely on it.
// [LAW:dataflow-not-control-flow] Rejection is a typed LaunchResult variant,
// not an exception, so callers stay on the same code path as other failures.
describe("launch — per-category rate-limit", () => {
  it("rejects a second click.pbcopy spawn inside the min interval", async () => {
    const first = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["x"],
      category: "click.pbcopy",
    });
    expect(first.ok).toBe(true);

    const second = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["y"],
      category: "click.pbcopy",
    });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe("rate-limited");
      expect(second.error ?? "").toContain("click.pbcopy");
    }
  });

  it("rate-limits click.open the same way", async () => {
    const first = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["x"],
      category: "click.open",
    });
    expect(first.ok).toBe(true);

    const second = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["y"],
      category: "click.open",
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe("rate-limited");
  });

  it("does not rate-limit categories without a configured policy", async () => {
    const first = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["x"],
      category: "user-shell",
    });
    const second = await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["y"],
      category: "user-shell",
    });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
  });

  it("rate-limited rejection does NOT record stats (no spawn happened)", async () => {
    const { handle, starts, ends } = makeSpyHandle();
    scoped({ stats: handle });
    // The first launch also starts the launcher's lifeline, metered as its own.
    await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["x"],
      category: "click.pbcopy",
    });
    const metered = { starts: [...starts], ends: ends.length };
    await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo",
      args: ["y"],
      category: "click.pbcopy",
    });
    // Only the first spawn went through onStart/onEnd. The second is data,
    // not a process, and must not pollute the histograms or per-category
    // counts.
    expect(metered.starts).toContain("click.pbcopy");
    expect({ starts, ends: ends.length }).toEqual(metered);
  });

  it("rate-limited rejection happens BEFORE the binary is invoked", async () => {
    // First call against a missing binary records a normal spawn-error and
    // arms the rate-limit timer. Second call must short-circuit with
    // "rate-limited" — proving the gate runs before spawn-error attribution.
    const first = await launch({
      ...OWNER_CONTEXT,
      bin: "/nonexistent/binary-rate-x9k7", args: [],
      category: "click.pbcopy",
    });
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.reason).toBe("spawn-error");

    const second = await launch({
      ...OWNER_CONTEXT,
      bin: "/nonexistent/binary-rate-x9k7", args: [],
      category: "click.pbcopy",
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toBe("rate-limited");
  });
});

// [LAW:types-are-the-program] A waited child cannot outlive the process that
// launched it. Cutting the lifeline's pipe is the EOF that process's death
// gives it, however the process died; the daemon e2e kills a real launcher.
describe("the lifeline", () => {
  const shell = (command: string) => ({
    ...OWNER_CONTEXT,
    bin: "/bin/sh",
    args: ["-c", `${command}; echo late`],
    category: "user-shell" as const,
  });

  // Each fault the lifeline's observer hears; null is a lifeline running again.
  let heard: Array<string | null>;
  beforeEach(() => {
    heard = [];
    scoped({
      observeWarnings: (change) => {
        if (change.kind === "lifeline") heard.push(change.fault);
      },
    });
  });

  it("ends every group in flight when the launcher's pipe closes", async () => {
    await using child = await heldGrandchild();
    const pending = launch(shell(child.command));
    await child.started();
    lifeline().cut();
    const r = await pending;
    expect(r).toMatchObject({ ok: false, reason: "signal", stdout: "" });
    await child.ended();
  });

  it("a lost lifeline stands as a warning, and the next launch replaces it holding every group in flight", async () => {
    await using firstChild = await heldGrandchild();
    const first = launch(shell(firstChild.command));
    const { pid: lostPid } = lifeline();
    process.kill(lostPid!, "SIGKILL");
    await eventually(
      () => heard.includes("exited SIGKILL"),
      "the lost lifeline's fault",
    );
    expect(lifelineWarning()).toEqual({
      kind: "lifeline",
      message:
        "programs launched now would outlive their launcher if it died: its launch lifeline exited SIGKILL, and the next launch starts another",
    });
    await using secondChild = await heldGrandchild();
    const second = launch(shell(secondChild.command));
    const replacement = lifeline();
    expect(replacement.pid).not.toBe(lostPid);
    await Promise.all([firstChild.started(), secondChild.started()]);
    await eventually(() => lifelineWarning() === null, "the replacement running");
    expect(heard.at(-1)).toBe(null);
    replacement.cut();
    expect(await first).toMatchObject({ ok: false, reason: "signal" });
    expect(await second).toMatchObject({ ok: false, reason: "signal" });
    await Promise.all([firstChild.ended(), secondChild.ended()]);
  });
});

// [LAW:single-enforcer] Every spawn crosses this module, so what a closed
// daemon left running is ended here, whichever owner's work it was.
describe("a launcher's scope", () => {
  const touching = (file: string) => ({
    ...OWNER_CONTEXT,
    bin: "/usr/bin/touch",
    args: [file],
    category: "user-shell" as const,
  });

  it("refuses every kind of launch once its signal has aborted, spawning nothing", async () => {
    const closing = new AbortController();
    scoped({}, closing);
    closing.abort(new Error("the daemon closed"));
    const marker = path.join(scratch, "scope-refused");

    expect(await launch(touching(marker))).toMatchObject({
      ok: false,
      reason: "aborted",
    });
    expect(launchDetachedSync(touching(marker))).toMatchObject({
      ok: false,
      reason: "aborted",
    });
    expect(
      launchJobSync(touching(marker), {
        stdout: path.join(scratch, "job.out"),
        stderr: path.join(scratch, "job.err"),
        status: path.join(scratch, "job.status"),
      }),
    ).toEqual({ ok: false, reason: "aborted", error: "the daemon closed" });

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("terminates a launch in flight that has no signal of its own", async () => {
    const closing = new AbortController();
    scoped({}, closing);
    const marker = path.join(scratch, "scope-started");
    const pending = launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", `touch '${marker}'; exec sleep 30`],
      category: "user-shell",
    });
    await eventually(() => fs.existsSync(marker), "the child started");

    closing.abort();

    expect(await pending).toMatchObject({ ok: false, reason: "aborted" });
  });

  // [LAW:no-silent-failure] Its signal lives as long as the daemon, so the
  // launches in flight share one listener on it, however many there are.
  it("ends every launch in flight through one listener on its signal", async () => {
    const closing = new AbortController();
    scoped({}, closing);
    const pending = Array.from({ length: 12 }, () =>
      launch({
        ...OWNER_CONTEXT,
        bin: "/bin/sleep",
        args: ["30"],
        category: "user-shell",
      }),
    );
    expect(getEventListeners(closing.signal, "abort")).toHaveLength(1);

    closing.abort();

    for (const result of await Promise.all(pending))
      expect(result).toMatchObject({ ok: false, reason: "aborted" });
  });

  it("a launch that outlasts its daemon's close reports to that daemon, not the next", async () => {
    const closing = new AbortController();
    const closed = makeSpyHandle();
    scoped({ stats: closed.handle }, closing);
    const pending = launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sleep",
      args: ["30"],
      category: "user-shell",
    });

    closing.abort();
    const next = new AbortController();
    const successor = makeSpyHandle();
    scoped({ stats: successor.handle }, next);
    await pending;

    expect(closed.ends.map((end) => end.category)).toEqual([
      "lifeline",
      "user-shell",
    ]);
    expect(successor.ends).toEqual([]);
    next.abort();
  });

  it("a closed launcher stays closed while another launches", async () => {
    const closing = new AbortController();
    const closed = makeSpyHandle();
    const first = systemLauncher(
      {
        ...PROCESS_MAIN,
        inherited: process.env,
        stats: closed.handle,
        signal: closing.signal,
      },
      systemTimekeeper,
    );
    closing.abort();
    const next = makeSpyHandle();
    scoped({ stats: next.handle });
    const echo = {
      ...OWNER_CONTEXT,
      bin: "/bin/echo", args: [],
      category: "user-shell",
    } as const;

    expect(await launch(echo)).toMatchObject({ ok: true });
    expect(await first.launch(echo)).toMatchObject({
      ok: false,
      reason: "aborted",
    });

    expect(closed.refused).toEqual(["user-shell"]);
    expect(closed.starts).toEqual([]);
    expect(next.refused).toEqual([]);
  });

  it("a launcher's rate limits are its own", async () => {
    const once = {
      ...OWNER_CONTEXT,
      bin: "/bin/echo", args: [],
      category: "click.open",
    } as const;
    expect(await launch(once)).toMatchObject({ ok: true });
    expect(await launch(once)).toMatchObject({
      ok: false,
      reason: "rate-limited",
    });
    scoped({});
    expect(await launch(once)).toMatchObject({ ok: true });
  });

  // [LAW:nothing-unseen] A launch that did nothing reads apart from one nobody
  // tried: each form says so to the owner's stats, and a started child is not
  // among them.
  it("every form meters its refusal, closed or rate-limited", async () => {
    const closing = new AbortController();
    const { handle, refused, starts } = makeSpyHandle();
    scoped({ stats: handle }, closing);
    const once = {
      ...OWNER_CONTEXT,
      bin: "/bin/echo", args: [],
      category: "click.open",
    } as const;
    expect(await launch(once)).toMatchObject({ ok: true });
    expect(await launch(once)).toMatchObject({ reason: "rate-limited" });
    expect(refused).toEqual(["click.open"]);

    closing.abort();
    const marker = path.join(scratch, "metered");
    await launch(touching(marker));
    launchDetachedSync(touching(marker));
    launchJobSync(touching(marker), {
      stdout: path.join(scratch, "metered.out"),
      stderr: path.join(scratch, "metered.err"),
      status: path.join(scratch, "metered.status"),
    });

    expect(refused.slice(1)).toEqual(Array(3).fill("user-shell"));
    expect(starts.filter((c) => c === "user-shell")).toEqual([]);
  });

  it("a launch its own caller aborted first is refused at the same gate, and metered", async () => {
    const { handle, refused, starts } = makeSpyHandle();
    scoped({ stats: handle });
    const marker = path.join(scratch, "caller-aborted");

    expect(
      await launch({
        ...OWNER_CONTEXT,
        ...touching(marker),
        signal: AbortSignal.abort(new Error("superseded")),
      }),
    ).toMatchObject({ ok: false, reason: "aborted", error: "superseded" });

    expect(refused).toEqual(["user-shell"]);
    expect(starts).toEqual([]);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it.each([false, true])("closing an unreleased job withdraws its start gate (stopped shell: %s)", async (stopped) => {
    const ending = new AbortController();
    scoped({}, ending);
    const marker = path.join(scratch, "withdrawn");
    const files = {
      stdout: marker + ".out",
      stderr: marker + ".err",
      status: marker + ".status",
    };
    const job = launchJobSync(touching(marker), files);
    if (!job.ok) throw new Error(job.error);
    if (stopped) process.kill(job.pid, "SIGSTOP");
    ending.abort();
    job.release();
    expect(await launcher.settled()).toEqual({ unreaped: [] });
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.existsSync(files.status)).toBe(false);
  });

  it("a refused job says what refused it", () => {
    scoped({});
    const once = {
      ...OWNER_CONTEXT,
      bin: "/bin/echo", args: [],
      category: "click.open",
    } as const;
    const files = {
      stdout: path.join(scratch, "limited.out"),
      stderr: path.join(scratch, "limited.err"),
      status: path.join(scratch, "limited.status"),
    };
    const first = launchJobSync(once, files);
    if (!first.ok) throw new Error(first.error);
    first.withdraw();

    expect(launchJobSync(once, files)).toEqual({
      ok: false,
      reason: "rate-limited",
      error: expect.stringContaining("rate-limited: click.open"),
    });
  });

  it("a retired lifeline records no fault, and nothing starts another while the scope refuses", async () => {
    const heard: Array<string | null> = [];
    const closing = new AbortController();
    scoped(
      {
        observeWarnings: (change) => {
          if (change.kind === "lifeline") heard.push(change.fault);
        },
      },
      closing,
    );
    await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo", args: [],
      category: "user-shell",
    });
    const { pid } = lifeline();
    expect(pid).toBeDefined();

    closing.abort();
    await launch({
      ...OWNER_CONTEXT,
      bin: "/bin/echo", args: [],
      category: "user-shell",
    });

    expect(lifeline().pid).toBeUndefined();
    await eventually(() => !processProbe.alive(pid!), "the lifeline exiting");
    expect(heard.filter((fault) => fault !== null)).toEqual([]);
  });
});

describe("launch input a child does not read", () => {
  const unread = "x".repeat(10 * 1024 * 1024);

  // [LAW:behavior-not-structure] Real pipe buffers exercise Node's native
  // stdin boundary. Comparing the whole answer retains errno, code, signal
  // and both streams in the failure report regardless of platform.
  it.each([
    ["exits successfully", "exit 0", { ok: true, exitCode: 0 }],
    [
      "refuses",
      "printf refused >&2; exit 1",
      {
        ok: false,
        reason: "non-zero",
        exitCode: 1,
        signal: null,
        stderr: "refused",
      },
    ],
    ["reads a prefix", "head -c 1 >/dev/null", { ok: true, exitCode: 0 }],
    [
      "ends by TERM",
      "kill -TERM $$",
      { ok: false, reason: "signal", exitCode: null, signal: "SIGTERM" },
    ],
    [
      "ends by KILL",
      "kill -KILL $$",
      { ok: false, reason: "signal", exitCode: null, signal: "SIGKILL" },
    ],
  ] as const)(
    "preserves the verdict when the child %s",
    async (_, script, exit) => {
      const opts = {
        ...OWNER_CONTEXT,
        category: "user-shell" as const,
        bin: "sh",
        args: ["-c", script],
        stdinInput: unread,
      };
      const expected = { stdout: "", stderr: "", ...exit };
      expect(await launch(opts)).toEqual(expected);
    },
  );

  it("reports a timeout as a timeout", async () => {
    const r = await launch({
      ...OWNER_CONTEXT,
      category: "user-shell",
      bin: "sleep",
      args: ["5"],
      stdinInput: unread,
      timeoutMs: span(100),
    });
    // The error names the bound, not the unread input.
    expect(r).toMatchObject({
      ok: false,
      reason: "timeout",
      error: "timed out after 0.1 s",
    });
  });
});
