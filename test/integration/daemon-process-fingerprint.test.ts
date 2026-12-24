import path from "node:path";
import {kernelFor} from "../../src/proc/kernel";
import {oldReleaseStartTime} from "../helpers/old-release";
import { spawn } from "node:child_process";
import { processLauncher } from "../helpers/host";
import {
  liveness,
  readOwnStartTime,
  sameLiveProcess,
  sameProcess,
  systemProbe,
  type StartTimeRead,
} from "../../src/proc/process-fingerprint";
import { arbitrateSocket } from "../../src/daemon/socket-lease";
import { type LaunchResult, type Launcher } from "../../src/proc/launcher";
import { spawnErrored } from "../../src/proc/launch";

// A released daemon wrote this exact string into its socket lease.
// [LAW:behavior-not-structure] A mismatch would evict the live owner.
const kernel = kernelFor(path.resolve("dist/index.mjs"));
(kernel ? test : test.skip)("kernel process identity agrees with a released daemon without starting commands", async () => {
  const launch = jest.fn();
  const probe = systemProbe({launch},kernel);
  expect(await probe.startTime(process.pid)).toEqual({kind:"start",token:await oldReleaseStartTime(process.pid)});
  expect(await probe.parentOf(process.pid)).toEqual({kind:"parent",pid:process.ppid});
  const child = spawn(process.execPath, ["-e",""], {stdio:"ignore"});
  await new Promise<void>(resolve=>child.once("exit",()=>resolve()));
  expect(await probe.startTime(child.pid!)).toMatchObject({kind:"unavailable"});
  expect(await probe.parentOf(child.pid!)).toEqual({kind:"gone"});
  // The machine's first process belongs to root, and its parent still reads.
  expect(await probe.parentOf(1)).toEqual({kind:"parent",pid:0});
  expect(launch).not.toHaveBeenCalled();
});

// The fallback still works in a checkout without the compiled module.
const realRead = (pid: number): Promise<StartTimeRead> =>
  systemProbe(processLauncher).startTime(pid);
const readStartTime = (
  pid: number,
  launch: Launcher["launch"],
): Promise<StartTimeRead> => systemProbe({ launch }).startTime(pid);

// A fake launcher yielding a fixed LaunchResult, so the reader's parse/branch
// logic is exercised without a real `ps`.
const launcher =
  (res: LaunchResult): Launcher["launch"] =>
  async () =>
    res;
const okStdout = (stdout: string): LaunchResult => ({
  ok: true,
  stdout,
  stderr: "",
  exitCode: 0,
});

// ─── readStartTime: real `ps`, injected fakes for the unavailable branches ────
//
// [LAW:behavior-not-structure] The live/dead cases run against the REAL `ps` so
// the test proves the actual interface (a live pid lists; a dead pid does not),
// not a mocked stand-in. The `unavailable` branch (no `ps`, ambiguous failure)
// is deterministically driven by an injected exec — there is no portable way to
// make the real `ps` vanish mid-test.

describe("readStartTime (real ps)", () => {
  test("our own live pid → start with a non-empty token", async () => {
    const r = await realRead(process.pid);
    expect(r.kind).toBe("start");
    if (r.kind === "start") expect(r.token.length).toBeGreaterThan(0);
  });

  // A dead pid yields no start-time row → `unavailable` (NOT a `gone` claim `ps`
  // cannot soundly make); sameLiveProcess then defers to kill(pid,0).
  test("a dead pid → unavailable (ps reports no start-time)", async () => {
    const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
    const deadPid: number = await new Promise((resolve) => {
      child.once("exit", () => resolve(child.pid as number));
    });
    expect((await realRead(deadPid)).kind).toBe("unavailable");
  });
});

describe("readStartTime (injected launcher — the unavailable branches)", () => {
  const fail = (
    reason: Exclude<
      Extract<LaunchResult, { ok: false }>["reason"],
      "spawn-error"
    >,
    stdout: string,
    exitCode: number | null = 1,
  ): LaunchResult => ({
    ok: false,
    reason,
    stdout,
    stderr: "",
    exitCode,
    signal: null,
  });

  // [FRAMING:representation] The token is only sound as an opaque equality key if
  // `ps` renders it deterministically — so the subprocess must pin BOTH the
  // locale (strftime format) and the timezone (localtime rendering).
  test("pins LC_ALL=C and TZ=UTC on the ps subprocess (locale- and tz-independent token)", async () => {
    let seenEnv: Readonly<Record<string, string | null>> | undefined;
    const capture: Launcher["launch"] = async (opts) => {
      seenEnv = opts.envOverlay;
      return okStdout("Thu Jul  9 05:04:25 2026");
    };
    await readStartTime(123, capture);
    expect(seenEnv?.LC_ALL).toBe("C");
    expect(seenEnv?.TZ).toBe("UTC");
  });

  test("ps binary missing (spawn-error) → unavailable", async () => {
    expect(
      (
        await readStartTime(
          123,
          launcher(spawnErrored({ kind: "not-found", program: "ps" })),
        )
      ).kind,
    ).toBe("unavailable");
  });

  // A non-zero exit CANNOT soundly distinguish "no such process" from "cannot
  // read a live process" (hardened /proc, permission-denied) — so it is always
  // `unavailable` and the alive/dead call defers to kill(pid,0). This is the
  // edge the code-review flagged: never false-dead a live owner from a `ps`
  // exit code.
  test("non-zero exit + empty stdout → unavailable (could be an access failure, not death)", async () => {
    expect(
      (await readStartTime(123, launcher(fail("non-zero", "")))).kind,
    ).toBe("unavailable");
  });

  test("non-zero exit + non-empty stdout → unavailable", async () => {
    expect(
      (
        await readStartTime(
          123,
          launcher(fail("non-zero", "Mon Jan  1 00:00:00 2024")),
        )
      ).kind,
    ).toBe("unavailable");
  });

  test("timeout → unavailable (cannot determine liveness)", async () => {
    expect((await readStartTime(123, launcher(fail("timeout", "")))).kind).toBe(
      "unavailable",
    );
  });

  // Exit 0 with empty output is anomalous — don't mint an empty-string
  // fingerprint that would spuriously match another empty read; defer to kill.
  test("exit 0 + empty stdout → unavailable (no empty-string fingerprint)", async () => {
    expect((await readStartTime(123, launcher(okStdout("  \n")))).kind).toBe(
      "unavailable",
    );
  });
});

// ─── sameLiveProcess: the pure liveness fold ──────────────────────────────────

describe("sameLiveProcess (pure fold over injected reads)", () => {
  const deps = (
    read: StartTimeRead,
    alive: boolean,
  ): Parameters<typeof sameLiveProcess>[2] & { pidAliveCalls: number } => {
    const d = {
      pidAliveCalls: 0,
      startTime: async () => read,
      alive: () => {
        d.pidAliveCalls++;
        return alive;
      },
    };
    return d;
  };

  test("alive + start + token matches lease → true (same process alive)", async () => {
    const d = deps({ kind: "start", token: "T" }, true);
    expect(await sameLiveProcess(10, "T", d)).toBe(true);
  });

  test("alive + start + token differs → false (recycled / restarted process)", async () => {
    const d = deps({ kind: "start", token: "OTHER" }, true);
    expect(await sameLiveProcess(10, "T", d)).toBe(false);
  });

  // A dead pid is stale whatever its lease recorded, so no start-time is read
  // for it: the common case after a daemon's exit spawns nothing.
  test("dead pid → false without reading a start-time", async () => {
    const read = jest.fn<Promise<StartTimeRead>, [number]>(async () => ({
      kind: "start",
      token: "T",
    }));
    expect(
      await sameLiveProcess(10, "T", { startTime: read, alive: () => false }),
    ).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  test("alive + unavailable → kill(pid,0) again", async () => {
    expect(
      await sameLiveProcess(
        10,
        "T",
        deps({ kind: "unavailable", detail: "x" }, true),
      ),
    ).toBe(true);
  });

  // A lease an older release wrote with no start time has nothing to compare:
  // sameProcess calls it incomparable, so a live pid is spared.
  test("alive + null recorded token → true", async () => {
    const d = deps({ kind: "start", token: "T" }, true);
    expect(await sameLiveProcess(10, null, d)).toBe(true);
  });

  // The read could not answer, and by the time it did the pid had ended: the
  // second kill(pid,0) is what calls it gone.
  test("start time unreadable and the pid has since died → false", async () => {
    let alive = true;
    const probe = {
      alive: () => alive,
      startTime: async (): Promise<StartTimeRead> => {
        alive = false;
        return { kind: "unavailable", detail: "ps timeout" };
      },
    };
    expect(await liveness(10, "T", probe)).toEqual({
      live: false,
      why: "is gone",
    });
  });
});

// [LAW:single-enforcer] The one identity comparison, over the token exactly
// as every release spells it.
describe("sameProcess", () => {
  const at = (startTime: string | null, pid = 10) => ({ pid, startTime });

  test("equal tokens are the same process, others are not", () => {
    expect(sameProcess(at("a"), at("a"))).toBe("same");
    expect(sameProcess(at("a"), at("b"))).toBe("different");
  });

  test("another pid is a different process whatever the tokens", () => {
    expect(sameProcess(at("a"), at("a", 11))).toBe("different");
  });

  test("a missing start time is incomparable, never a mismatch", () => {
    expect(sameProcess(at(null), at("a"))).toBe("incomparable");
    expect(sameProcess(at("a"), at(null))).toBe("incomparable");
  });
});

describe("liveness", () => {
  const probe = (read: StartTimeRead) => ({
    alive: () => true,
    startTime: async () => read,
  });

  test("an unreadable start time says why the owner was spared", async () => {
    expect(
      await liveness(10, "T", probe({ kind: "unavailable", detail: "EACCES" })),
    ).toEqual({ live: true, why: "is alive, start time unreadable: EACCES" });
  });
});

describe("the system probe's identity check", () => {
  // The machine's kill(pid,0) on a pid that has ended, beside a start-time
  // read that records every call: a dead pid is judged with no read at all.
  test("a dead pid is stale and its start time is never read", async () => {
    const read = jest.fn<Promise<StartTimeRead>, [number]>();
    const probe = {
      alive: systemProbe(processLauncher).alive,
      startTime: read,
    };
    const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    await new Promise<void>((resolve) => child.once("exit", () => resolve()));
    expect(await sameLiveProcess(child.pid!, "any", probe)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  test("a live pid recorded under another start-time is reclaimed", async () => {
    const probe = systemProbe(processLauncher);
    const now = await probe.startTime(process.pid);
    if (now.kind !== "start") throw new Error(`no start time: ${now.detail}`);
    expect(
      await arbitrateSocket(
        {
          kind: "owned",
          pid: process.pid,
          // A start time this pid does not have: its earlier owner's.
          startTime: `${now.token}0`,
        },
        -1,
        (pid, startTime) => liveness(pid, startTime, probe),
      ),
    ).toMatchObject({ kind: "reclaim" });
  });
});

describe("readOwnStartTime", () => {
  test("our own pid → a token", async () => {
    expect(
      (await readOwnStartTime(process.pid, realRead)).length,
    ).toBeGreaterThan(0);
  });

  // [LAW:no-silent-failure] A daemon that cannot name itself refuses to boot,
  // so the reason is the error, never a null start time written down.
  test("unavailable read → an error carrying the reason", async () => {
    await expect(
      readOwnStartTime(process.pid, async () => ({
        kind: "unavailable",
        detail: "no ps",
      })),
    ).rejects.toThrow(/own start time: no ps/);
  });

  test("start read → the token", async () => {
    expect(
      await readOwnStartTime(1, async () => ({ kind: "start", token: "TOK" })),
    ).toBe("TOK");
  });
});
