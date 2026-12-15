import { span, type Span } from "../../src/proc/launcher";
import { PROCESS_MAIN } from "../helpers/process-main";
import { fixtureFakeLauncher } from "../helpers/scripted-launcher";
import {
  createLauncher,
  MAX_CAPTURED_BYTES,
  warnOnStderr,
} from "../../src/proc/launch";
import { processWarnings } from "../helpers/process-warnings";
import { UNMETERED } from "../../src/proc/stats-handle";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import type { Spawner } from "../../src/proc/spawner";
import {
  OWNER_CONTEXT,
  type LaunchResult,
  type LaunchContext,
} from "../../src/proc/launcher.js";
import {
  cannotRun,
  exits,
  floods,
  hangs,
  ignoring,
  program,
  runsFor,
  shell,
} from "../../src/proc/spawner-fake";
import {
  fakeLauncher,
  turns,
} from "../../scripts/lib/draw-fixtures/fake-launcher";
import { heldClock } from "../helpers/held-clock";
import { clockOver } from "../../src/time";

// The compiler rejects both an omitted choice and an explicit undefined.
type ExplicitContext<T extends LaunchContext> = T;
// @ts-expect-error a directory also requires an environment
type NoEnvironment = ExplicitContext<{ cwd: string }>;
// @ts-expect-error an environment also requires a directory
type NoDirectory = ExplicitContext<{ environment: {} }>;
// @ts-expect-error undefined cannot stand for inheritance
type UndefinedDirectory = ExplicitContext<{ cwd: undefined; environment: {} }>;
// @ts-expect-error undefined cannot stand for inheritance
type UndefinedEnvironment = ExplicitContext<{
  cwd: string;
  environment: undefined;
}>;
type ExplicitOwner<T extends Parameters<typeof createLauncher>[0]> = T;
// @ts-expect-error a component must supply its lifetime
type NoLifetime = ExplicitOwner<{ inherited: {} }>;
type ScriptedOwner<T extends Parameters<typeof fakeLauncher>[1]> = T;
// @ts-expect-error a scripted OS has the same required lifetime
type NoScriptedLifetime = ScriptedOwner<{ inherited: {} }>;

type BoundTools<
  T extends import("../../src/proc/launcher").ContextualLauncher,
> = T;
type RawTools = Pick<import("../../src/proc/launcher").Launcher, "launch">;
// @ts-expect-error fixed desktop tools need a launcher bound to a context
type UnboundTools = BoundTools<RawTools>;

// [LAW:behavior-not-structure] What a launch promises its caller, proved on the
// production launcher over a scripted OS and a held clock: no process starts, no
// time passes, and the cases that used to sleep for a timeout run at once.

function rig() {
  const clock = heldClock(new Date(1_000_000));
  const fake = fixtureFakeLauncher(clock, {});
  const advance = async (ms: number) => {
    clock.advance(ms);
    await turns();
  };
  return { clock, advance, ...fake };
}

const sh = (
  command: string,
  extra: { timeoutMs?: Span; signal?: AbortSignal } = {},
) => ({
  ...OWNER_CONTEXT,
  bin: "/bin/sh",
  args: ["-c", command],
  category: "user-shell" as const,
  ...extra,
});

// Lets a launch that was started settle, whatever it takes of the clock.
async function settled(
  r: ReturnType<typeof rig>,
  launch: Promise<LaunchResult>,
  step = 50,
): Promise<LaunchResult> {
  let result: LaunchResult | undefined;
  void launch.then((v) => (result = v));
  for (let i = 0; i < 200 && result === undefined; i++) await r.advance(step);
  if (result === undefined) throw new Error("the launch never settled");
  return result;
}

describe("a launch over a scripted OS", () => {
  test("settling on pipe close releases the deferred process-group check", async () => {
    const r = rig();
    r.spawner.program(shell("done"), exits(0));
    const launched = r.launcher.launch(sh("done"));
    await r.advance(0);
    expect(await launched).toMatchObject({ ok: true });
    // Give the exit continuation its turn without firing deferred clock work.
    await turns();
    expect(r.clock.pending()).toBe(0);
  });

  test("a program that exits 0 gives its output", async () => {
    const r = rig();
    r.spawner.program(shell("echo hi"), exits(0, "hi\n", "warn"));
    expect(await settled(r, r.launcher.launch(sh("echo hi")))).toEqual({
      ok: true,
      stdout: "hi\n",
      stderr: "warn",
      exitCode: 0,
    });
  });

  test("a non-zero exit is its own reason, with the code", async () => {
    const r = rig();
    r.spawner.program(shell("false"), exits(3, "", "bad"));
    expect(await settled(r, r.launcher.launch(sh("false")))).toMatchObject({
      ok: false,
      reason: "non-zero",
      exitCode: 3,
      stderr: "bad",
    });
  });

  test("a program nobody scripted fails to start, as a missing binary does", async () => {
    const r = rig();
    const result = await settled(r, r.launcher.launch(sh("anything")));
    expect(result).toMatchObject({
      ok: false,
      reason: "spawn-error",
      failure: { kind: "not-found", program: "/bin/sh" },
      error: "/bin/sh does not exist",
    });
  });

  test("a program that outlives its timeout is ended and the reason is the timeout", async () => {
    const r = rig();
    r.spawner.program(shell("sleep 60"), hangs());
    const launch = r.launcher.launch(sh("sleep 60", { timeoutMs: span(1000) }));
    await r.advance(999);
    let early = false;
    void launch.then(() => (early = true));
    await r.advance(0);
    expect(early).toBe(false);
    expect(await settled(r, launch)).toMatchObject({
      ok: false,
      reason: "timeout",
      signal: "SIGTERM",
    });
    expect(r.started()[0]!.signals).toEqual(["SIGTERM"]);
  });

  test("a program that ignores the timeout's signal is killed after the grace", async () => {
    const r = rig();
    r.spawner.program(shell("stubborn"), ignoring(["SIGTERM"], hangs()));
    const launch = r.launcher.launch(sh("stubborn", { timeoutMs: span(100) }));
    expect(await settled(r, launch, 10)).toMatchObject({
      ok: false,
      reason: "timeout",
      signal: "SIGKILL",
    });
    expect(r.started()[0]!.signals).toEqual(["SIGTERM", "SIGKILL"]);
  });

  test("the caller's signal ends a launch, and the reason is the abort", async () => {
    const r = rig();
    r.spawner.program(shell("sleep 60"), hangs());
    const stop = new AbortController();
    const launch = r.launcher.launch(sh("sleep 60", { signal: stop.signal }));
    await r.advance(10);
    stop.abort(new Error("no longer wanted"));
    expect(await settled(r, launch, 10)).toMatchObject({
      ok: false,
      reason: "aborted",
    });
  });

  // A deadline is judged one deferred turn after its timer fires. This case
  // counts that one turn on purpose: the window between the two is its subject.
  test("an abort between a deadline's timer and its judgment is the reason, and the settled launch leaves no timer armed", async () => {
    const r = rig();
    r.spawner.program(shell("sleep 60"), hangs());
    const stop = new AbortController();
    const launch = r.launcher.launch(
      sh("sleep 60", { timeoutMs: span(1000), signal: stop.signal }),
    );
    await r.advance(999);
    // The deadline's timer alone: the bound has come, and nothing is judged.
    expect(r.clock.advanceNext(r.clock.monotonic() + 1)).toBe(true);
    expect(r.started()[0]!.signals).toEqual([]);
    stop.abort(new Error("no longer wanted"));
    expect(await settled(r, launch, 10)).toMatchObject({
      ok: false,
      reason: "aborted",
    });
    expect(r.clock.pending()).toBe(0);
  });

  test("a program that writes past the bound is ended, with the first bytes kept", async () => {
    const r = rig();
    r.spawner.program(shell("yes"), floods(MAX_CAPTURED_BYTES + 100_000));
    const result = await settled(r, r.launcher.launch(sh("yes")), 10);
    expect(result).toMatchObject({ ok: false, reason: "output-limit" });
    expect((result as { stdout: string }).stdout).toHaveLength(
      MAX_CAPTURED_BYTES,
    );
  });

  test("a category's interval refuses a start inside it, restarts on the refusal, and starts nothing", async () => {
    const r = rig();
    r.spawner.program(shell("pbcopy"), exits(0));
    const click = {
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", "pbcopy"],
      category: "click.pbcopy" as const,
    };
    expect(await settled(r, r.launcher.launch(click))).toMatchObject({
      ok: true,
    });
    expect(await r.launcher.launch(click)).toMatchObject({
      ok: false,
      reason: "rate-limited",
    });
    // Each refusal restarts the interval: 800 ms after the start, 400 ms
    // after the last click, the third is refused as well.
    await r.advance(400);
    expect(await r.launcher.launch(click)).toMatchObject({
      ok: false,
      reason: "rate-limited",
    });
    await r.advance(400);
    expect(await r.launcher.launch(click)).toMatchObject({
      ok: false,
      reason: "rate-limited",
    });
    expect(r.started()).toHaveLength(1);
    await r.advance(500);
    expect(await settled(r, r.launcher.launch(click))).toMatchObject({
      ok: true,
    });
  });

  test("a program that runs for a while is waited for, on the clock", async () => {
    const r = rig();
    r.spawner.program(shell("slow"), runsFor(400, exits(0, "done")));
    let result: LaunchResult | undefined;
    void r.launcher.launch(sh("slow")).then((v) => (result = v));
    await r.advance(399);
    expect(result).toBeUndefined();
    await r.advance(10);
    expect(result).toMatchObject({ ok: true, stdout: "done" });
  });
});

describe("an owner's launcher over a scripted OS", () => {
  test.each([0, -1, Number.NaN, Infinity])(
    "a launch bound of %s is refused where it is made",
    (ms) => {
      expect(() => span(ms)).toThrow(/positive span/);
    },
  );

  // A pipe a descendant still holds after its launch settled, which then fails
  // to read: a captured launch and a channel say so alike.
  test.each(["captured", "relayed"] as const)(
    "a %s pipe that fails to read after its launch settled is a pipe event",
    async (form) => {
      const r = rig();
      r.spawner.program(shell("leaves a reader"), exits(0));
      const held = Object.assign(new PassThrough(), { ref() {}, unref() {} });
      const spawner: Spawner = {
        ...r.spawner,
        spawn: (bin, args, options) =>
          Object.assign(r.spawner.spawn(bin, args, options), { stdout: held }),
      };
      const warnings: unknown[] = [];
      const launcher = createLauncher(
        {
          stats: UNMETERED,
          inherited: {},
          signal: r.ownerSignal,
          observeWarnings: (change) => warnings.push(change),
        },
        r.clock,
        spawner,
      );
      const opts = sh("leaves a reader");
      const ended =
        form === "captured"
          ? launcher.launch(opts)
          : launcher.launchChannel({
              ...opts,
              heard: { stdout: () => {}, stderr: () => {} },
            }).ended;
      expect(await settled(r, ended)).toMatchObject({ ok: true });
      held.destroy(new Error("the descendant's pipe broke"));
      await r.advance(0);
      expect(warnings).toEqual([
        {
          kind: "launch-pipes",
          text: expect.stringContaining("output failed to read"),
        },
      ]);
      // The launch is over and its group released: the error signals nothing.
      expect(r.spawner.spawned.flatMap((s) => s.signals)).toEqual([]);
    },
  );

  test("a job whose native spawn cannot allocate stdio returns a failure and consumes the native error", async () => {
    const r = rig();
    const spawner: Spawner = {
      ...r.spawner,
      spawn(bin, args, options) {
        const child = r.spawner.spawn(bin, args, options);
        // The unscripted fake emits its native spawn error on the next turn.
        return Object.assign(child, { stdin: null });
      },
    };
    const launcher = createLauncher(
      { ...PROCESS_MAIN, inherited: {}, signal: r.ownerSignal },
      r.clock,
      spawner,
    );
    const result = launcher.launchJobSync(sh("unused"), {
      stdout: "unused.out",
      stderr: "unused.err",
      status: "unused.status",
    });
    expect(result).toMatchObject({ ok: false, reason: "spawn-error" });
    await r.advance(1);
    expect(await launcher.settled()).toEqual({ unreaped: [] });
  });

  test("a refused escalation warns its process once, and its launcher settles on the unreaped gate until its child closes", async () => {
    const threw: Array<{ task: string; thrown: unknown }> = [];
    const clock = heldClock(new Date(1000), (source) =>
      clockOver(source, (task, thrown) => threw.push({ task, thrown })),
    );
    const owner = new AbortController();
    const { spawner } = fakeLauncher(clock, {
      ...PROCESS_MAIN,
      inherited: {},
      signal: owner.signal,
    });
    spawner.program((bin) => bin === "/bin/sh", runsFor(1000, exits(0)));
    const cause = Object.assign(new Error("operation not permitted"), {
      code: "EPERM",
    });
    const signalGroup = jest.fn(() => {
      throw cause;
    });
    // Heard from Node itself: a stand-in for Node takes what Node refuses.
    const warnings = await processWarnings();
    const refusal = {
      name: "Warning",
      message: expect.stringContaining("operation not permitted"),
    };
    const launcher = createLauncher(
      { ...PROCESS_MAIN, inherited: {}, signal: owner.signal },
      clock,
      { ...spawner, signalGroup },
    );
    const job = launcher.launchJobSync(sh("never started"), {
      stdout: "unused.out",
      stderr: "unused.err",
      status: "unused.status",
    });
    if (!job.ok) throw new Error(job.error);
    owner.abort();
    job.release();
    const settlement = launcher.settled();
    clock.advance(250);
    expect(signalGroup.mock.calls).toEqual([[job.pid, "SIGKILL"]]);
    expect(await settlement).toEqual({ unreaped: ["user-shell"] });
    // No task of the launcher threw: neither the refusal out of its timer,
    // which would end an ordinary launcher process, nor its sink at the
    // warning.
    expect(threw).toEqual([]);
    expect(await warnings.told()).toEqual([refusal]);
    clock.advance(750);
    expect(await launcher.settled()).toEqual({ unreaped: [] });
    expect(spawner.spawned[0]!.stdin).toBe("");
    expect(await warnings.told()).toEqual([refusal]);
  });

  test.each([false, true])(
    "retires a terminated group while a pipe is still held (member outlives leader: %s)",
    async (memberSurvives) => {
      const r = rig();
      const command = "held descriptor";
      r.spawner.program(shell(command), hangs());
      let group: number | undefined;
      let member = memberSurvives;
      const signals: NodeJS.Signals[] = [];
      const spawner: Spawner = {
        ...r.spawner,
        spawn(bin, args, options) {
          const child = r.spawner.spawn(bin, args, options);
          if (!shell(command)(bin, args)) return child;
          group = child.pid;
          // A process outside the group holds a pipe. Leader exit is
          // delivered, but a child close is unavailable to the launcher.
          const events = new EventEmitter();
          child.once("exit", (code, signal) =>
            events.emit("exit", code, signal),
          );
          return Object.assign(Object.create(child) as typeof child, {
            on: events.on.bind(events),
            once: events.once.bind(events),
            off: events.off.bind(events),
          });
        },
        groupGone: (pid) =>
          (pid !== group || !member) && r.spawner.groupGone(pid),
        signalGroup(pid, signal) {
          if (pid === group) signals.push(signal);
          r.spawner.signalGroup(pid, signal);
        },
      };
      const launcher = createLauncher(
        { ...PROCESS_MAIN, inherited: {}, signal: r.ownerSignal },
        r.clock,
        spawner,
      );
      const stop = new AbortController();
      let result: LaunchResult | undefined;
      void launcher
        .launch(sh(command, { signal: stop.signal }))
        .then((value) => {
          result = value;
        });
      stop.abort();
      await r.advance(0);
      if (memberSurvives) expect(result).toBeUndefined();
      member = false;
      await r.advance(100);
      expect(result).toMatchObject({ ok: false, reason: "aborted" });
      // Once absence is observed even a later positive group lookup
      // cannot renew the launch's authority over that numeric id.
      member = true;
      await r.advance(1_000);
      expect(signals).toEqual(["SIGTERM"]);
    },
  );

  test("closing the owner ends what is in flight and refuses what comes after", async () => {
    const clock = heldClock(new Date(1_000_000));
    const closing = new AbortController();
    const { launcher, spawner, started } = fakeLauncher(clock, {
      ...PROCESS_MAIN,
      inherited: {},
      signal: closing.signal,
    });
    spawner.program(shell("sleep 60"), hangs());
    const inFlight = launcher.launch(sh("sleep 60"));
    clock.advance(10);
    await turns();
    closing.abort(new Error("daemon closing"));
    clock.advance(1000);
    await turns();
    expect(await inFlight).toMatchObject({ ok: false, reason: "aborted" });
    const group = started()[0]!.pid;
    const lifeline = spawner.spawned.find(({ bin }) => bin === "awk");
    expect(lifeline?.stdin.trimEnd().split("\n").at(-1)).toBe(`- ${group}`);
    expect(await launcher.launch(sh("sleep 60"))).toMatchObject({
      ok: false,
      reason: "aborted",
    });
    expect(started()).toHaveLength(1);
  });
});

// Node prints a warning's name before its message, so on a process main's
// stderr the name is how loud the launcher is being.
describe("a process main's warning sink", () => {
  test.each([
    [
      "a lost lifeline, as a warning",
      { kind: "lifeline", fault: "exited 1" },
      {
        name: "Warning",
        message: expect.stringContaining("its launch lifeline exited 1"),
      },
    ],
    [
      "a lifeline running again, as a notice",
      { kind: "lifeline", fault: null },
      { name: "Notice", message: "launch lifeline running again" },
    ],
  ] as const)("tells its process of %s", async (_what, change, told) => {
    const warnings = await processWarnings();
    warnOnStderr(change);
    expect(await warnings.told()).toEqual([told]);
  });
});

test("closing a scripted fixture reaps its TERM-ignoring child and lifeline while another fixture remains usable", async () => {
  const first = rig();
  first.spawner.program(shell("work"), ignoring(["SIGTERM"], hangs()));
  const work = first.launcher.launch(sh("work"));
  await turns();
  await first.close();
  expect(await work).toMatchObject({ reason: "aborted", signal: "SIGKILL" });
  expect(first.spawner.spawned.every((child) => child.ended !== null)).toBe(
    true,
  );
  const second = rig();
  second.spawner.program(shell("work"), exits(0, "next"));
  expect(
    await settled(second, second.launcher.launch(sh("work"))),
  ).toMatchObject({ ok: true, stdout: "next" });
});

describe("a launch on the terminal", () => {
  const agent = {
    ...OWNER_CONTEXT,
    bin: "agent",
    args: ["--go"],
    envOverlay: { GONE: null, SET: "yes" },
    category: "agent.launch" as const,
  };
  function terminal() {
    const clock = heldClock(new Date(0));
    const owner = new AbortController();
    const fake = fakeLauncher(clock, {
      ...PROCESS_MAIN,
      inherited: { GONE: "inherited", KEPT: "inherited" },
      signal: owner.signal,
    });
    const advance = async () => {
      clock.advance(0);
      await turns();
    };
    return { ...fake, owner, advance };
  }

  test("starts in its starter's group with the terminal, and reports how it ended", async () => {
    const t = terminal();
    t.spawner.program(program("agent"), exits(3));
    const start = await t.launcher.launchForeground(agent);
    if (start.kind !== "started") throw new Error(start.error);
    const [spawn] = t.started();
    expect(spawn).toMatchObject({
      bin: "agent",
      args: ["--go"],
      pid: start.pid,
    });
    expect(spawn!.options).toMatchObject({ detached: false, stdio: "inherit" });
    expect(spawn!.options.env).toEqual({ KEPT: "inherited", SET: "yes" });
    await t.advance();
    expect(await start.ended).toEqual({ kind: "exit", code: 3 });
  });

  test("a program that is not there never starts, and says it is not on PATH", async () => {
    const t = terminal();
    const pending = t.launcher.launchForeground(agent);
    await t.advance();
    expect(await pending).toEqual({
      kind: "failed",
      failure: { kind: "not-found", program: "agent" },
      error: "agent is not on PATH",
    });
  });

  test("a program found that cannot run never starts, and says why", async () => {
    const t = terminal();
    t.spawner.program(program("agent"), cannotRun("EACCES"));
    const pending = t.launcher.launchForeground(agent);
    await t.advance();
    expect(await pending).toEqual({
      kind: "failed",
      failure: { kind: "not-runnable", program: "agent", code: "EACCES" },
      error: "agent cannot be run (EACCES)",
    });
  });

  test("a signal sent to it reaches it, and its end names the signal", async () => {
    const t = terminal();
    t.spawner.program(program("agent"), hangs());
    const start = await t.launcher.launchForeground(agent);
    if (start.kind !== "started") throw new Error(start.error);
    start.signal("SIGTERM");
    await t.advance();
    expect(await start.ended).toEqual({ kind: "signal", signal: "SIGTERM" });
  });

  test("its owner's close ends it, and a closed owner starts none", async () => {
    const t = terminal();
    t.spawner.program(program("agent"), hangs());
    const start = await t.launcher.launchForeground(agent);
    if (start.kind !== "started") throw new Error(start.error);
    t.owner.abort(new Error("closing"));
    await t.advance();
    expect(await start.ended).toEqual({ kind: "signal", signal: "SIGTERM" });
    expect(await t.launcher.launchForeground(agent)).toEqual({
      kind: "declined",
      error: "closing",
    });
  });
});
