import { UNMETERED } from "../../../src/proc/stats-handle";
// A launcher's `settled`: what a close's value is made of. Each case aborts its
// owner, as a close does, and reads what that left running.

import { OWNER_CONTEXT } from "../../../src/proc/launcher.js";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { processProbe } from "../../helpers/host";
import { warningOf } from "../../../src/proc/launch";
import { systemLauncher } from "../../../src/proc/system-launcher";
import { clockOver, systemTimers } from "../../../src/time";
import { eventually, testAnswer } from "../../helpers/test-end";
import { systemTimekeeper } from "../../../scripts/lib/system-clock";

const scope = () => {
  const closing = new AbortController();
  const launcher = systemLauncher(
    {
      stats: UNMETERED, inherited: process.env,
      signal: closing.signal,
      observeWarnings: () => {},
    },
    systemTimekeeper,
  );
  releaseTestFixture("the settling launcher", async () => {
    closing.abort();
    expect(await launcher.settled()).toEqual({ unreaped: [] });
  });
  return { closing, launcher };
};

describe("a launcher settles", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "launcher-settled-"));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  test("once a child that ignores SIGTERM is killed, and its lifeline is gone", async () => {
    const { closing, launcher } = scope();
    const up = path.join(dir, "up");
    const run = launcher.launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: ["-c", `trap '' TERM; touch '${up}'; exec sleep 30`],
      category: "user-shell",
    });
    const lifeline = launcher.__lifelineForTest().pid as number;
    await eventually(() => existsSync(up), "the child ignoring SIGTERM");
    closing.abort(new Error("closed"));
    await expect(launcher.settled()).resolves.toEqual({ unreaped: [] });
    await expect(run).resolves.toMatchObject({
      reason: "aborted",
      signal: "SIGKILL",
    });
    expect(processProbe.alive(lifeline)).toBe(false);
  });

  // The sink hands Node each warning as an Error, and under Jest Node throws
  // at it: `process.emitWarning` takes an object only when it is `instanceof`
  // its own realm's Error, and this file's Error is a vm context's. The
  // lifeline cannot start, so the launcher warns from inside its child's
  // `error` event, and Node counts a child's close only once every listener of
  // that event has returned. A real child, since a scripted one has no such
  // handler for a throw to cut short. The case ends its own launcher within
  // its own timeout: left to the file's end, one that never settled fails the
  // whole file there, and no case's result is reported.
  test(
    "though its warning sink throws at the Error it is handed, inside the lifeline's own end",
    async () => {
      const closing = new AbortController();
      const threw: Array<{ task: string; thrown: unknown }> = [];
      const launcher = systemLauncher(
        {
          stats: UNMETERED,
          // No awk on this path.
          inherited: { PATH: dir },
          signal: closing.signal,
          observeWarnings: (change) =>
            process.emitWarning(new Error(warningOf(change).message)),
        },
        clockOver(systemTimers, (task, thrown) => threw.push({ task, thrown })),
      );
      expect(
        await launcher.launch({
          ...OWNER_CONTEXT,
          bin: "/bin/echo",
          args: [],
          category: "user-shell",
        }),
      ).toMatchObject({ ok: true });
      closing.abort();
      expect(
        await testAnswer(launcher.settled(), "the launcher settling"),
      ).toEqual({ unreaped: [] });
      expect(threw).toEqual([
        {
          task: "lifeline warning",
          thrown: expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }),
        },
      ]);
    },
    5_000,
  );

  test("with what a killed child wrote while the loop was busy", async () => {
    const { closing, launcher } = scope();
    const up = path.join(dir, "up");
    const run = launcher.launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: [
        "-c",
        `trap 'echo LAST >&2' TERM; touch '${up}'; while :; do sleep 0.05; done`,
      ],
      category: "user-shell",
    });
    await eventually(() => existsSync(up), "the child trapping SIGTERM");
    // From the check phase timers run next: past the grace, the kill comes
    // before any read.
    await new Promise((turn) => setImmediate(turn));
    closing.abort(new Error("closed"));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    await expect(run).resolves.toMatchObject({
      reason: "aborted",
      stderr: expect.stringContaining("LAST"),
    });
    await launcher.settled();
  });

  test("naming a launch the OS would not let it end, until that child exits, whatever holds its pipes", async () => {
    const { closing, launcher } = scope();
    const pidFile = path.join(dir, "refused");
    const run = launcher.launch({
      ...OWNER_CONTEXT,
      bin: "/bin/sh",
      args: [
        "-c",
        `echo $$ > '${pidFile}.tmp'; mv '${pidFile}.tmp' '${pidFile}'; sleep 8 & exec sleep 30`,
      ],
      category: "user-shell",
    });
    await eventually(() => existsSync(pidFile), "the child started");
    const refuse = jest.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
    });
    closing.abort(new Error("closed"));
    await expect(run).resolves.toMatchObject({ reason: "signal-refused" });
    await expect(launcher.settled()).resolves.toEqual({
      unreaped: ["user-shell"],
    });
    refuse.mockRestore();
    process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
    await eventually(
      async () => (await launcher.settled()).unreaped.length === 0,
      "the refused child exited",
    );
  });
});
