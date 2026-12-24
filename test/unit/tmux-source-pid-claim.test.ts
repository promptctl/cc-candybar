import { createTmuxSourceEdges } from "../../src/daemon/tmux-source-edge";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { LaunchResult } from "../../src/proc/launcher";
import type { ParentRead } from "../../src/proc/process-fingerprint";
import { heldClock } from "../helpers/held-clock";

const pane = { pid: 100, tty: "/dev/ttys001" };
const claim = { sid: sessionIdOf("muse-session"), pid: 200 };
const listing = ["100 1 100 100 ttys001", "200 100 100 100 ttys001"].join("\n");
// A machine that has no other process to read.
const gone = async (): Promise<ParentRead> => ({ kind: "gone" });
const confirmed = { kind: "confirmed", sid: claim.sid, pid: 200, through: 200 };
const read = (stdout: string): LaunchResult => ({
  ok: true,
  stdout,
  stderr: "",
  exitCode: 0,
});

test("a failed terminal read leaves the claim unconfirmed until a fresh read succeeds without ps", async () => {
  const launch = jest.fn(async () => read(listing));
  const terminal = jest
    .fn(() => [
      { pid: 100, parent: 1, group: 100, foreground: 200 },
      { pid: 200, parent: 100, group: 200, foreground: 200 },
    ])
    .mockImplementationOnce(() => {
      throw new Error("terminal unavailable");
    });
  const edges = createTmuxSourceEdges(
    { launch, clock: heldClock(new Date(0)) },
    { terminal, parentOf: gone },
  );
  expect((await edges.inspect(pane, [claim])).kind).toBe("unknown");
  expect(await edges.inspect(pane, [claim])).toEqual(confirmed);
  expect(launch).not.toHaveBeenCalled();
});

test("nearby checks share one read and decide each pane and claim independently", async () => {
  const clock = heldClock(new Date(0));
  const crowded = Array.from(
    { length: 129 },
    (_, i) => `${500 + i} 500 500 500 ttys002`,
  );
  const launch = jest.fn(async () => read([listing, ...crowded].join("\n")));
  const edges = createTmuxSourceEdges({ launch, clock });
  const present = edges.inspect(pane, [claim]);
  clock.advance(30);
  const outside = edges.inspect(pane, [{ ...claim, pid: 999 }]);
  const missing = edges.inspect({ ...pane, tty: "/dev/ttys009" }, [claim]);
  const full = edges.inspect({ pid: 500, tty: "/dev/ttys002" }, [claim]);
  clock.advance(75);
  expect(await present).toEqual(confirmed);
  expect(await outside).toEqual({
    kind: "unknown",
    reason:
      "no reported process in the source pane foreground (999: process 999 has ended)",
  });
  expect(await missing).toEqual({
    kind: "unknown",
    reason: "source pane root has no matching foreground tty",
  });
  expect(await full).toEqual({
    kind: "unknown",
    reason: "too many processes on the source tty",
  });
  expect(launch).toHaveBeenCalledTimes(1);
});

test("a later verification gets a fresh foreground even while the old read is pending", async () => {
  const clock = heldClock(new Date(0));
  // [LAW:behavior-not-structure] The process changes foreground after
  // ps has started and before its old listing reaches the caller.
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<LaunchResult>();
  const launch = jest
    .fn(async () => read(listing.replace("200 100 100", "200 100 200")))
    .mockImplementationOnce(() => {
      started.resolve();
      return first.promise;
    });
  const edges = createTmuxSourceEdges({ launch, clock });
  const before = edges.inspect(pane, [claim]);
  clock.advance(75);
  await started.promise;
  const after = edges.inspect(pane, [claim]);
  clock.advance(75);
  // Let the completed 75 ms wait resume while the original read is held.
  await Promise.resolve();
  expect(launch).toHaveBeenCalledTimes(1);
  const joined = edges.inspect(pane, [claim]);
  first.resolve(read(listing));
  expect(await before).toEqual(confirmed);
  expect((await after).kind).toBe("unknown");
  expect(await joined).toEqual(await after);
  expect(launch).toHaveBeenCalledTimes(2);
});

test("Linux shares a fresh process table for nearby pane reports without launching ps", async () => {
  const clock = heldClock(new Date(0));
  const launch = jest.fn(async () => read(listing));
  const terminals = jest.fn(async (ttys: ReadonlySet<string>) => {
    expect([...ttys]).toEqual([pane.tty, "/dev/pts/9"]);
    return new Map([
      [
        pane.tty,
        new Map([
          [100, { pid: 100, parent: 1, group: 100, foreground: 200 }],
          [200, { pid: 200, parent: 100, group: 200, foreground: 200 }],
        ]),
      ],
    ]);
  });
  const edges = createTmuxSourceEdges(
    { launch, clock },
    { terminals, parentOf: gone },
  );
  const a = edges.inspect(pane, [claim]);
  const b = edges.inspect({ ...pane, tty: "/dev/pts/9" }, [claim]);
  clock.advance(75);
  expect(await a).toEqual(confirmed);
  expect((await b).kind).toBe("unknown");
  expect(terminals).toHaveBeenCalledTimes(1);
  expect(launch).not.toHaveBeenCalled();
});

// The pane's shell (100) runs a pty wrapper (300) in its foreground, which
// shows an agent (400) from a pty of its own. An agent that ran in the same
// shell and exited (500) left its claim behind.
const wrapped = [
  { pid: 100, parent: 1, group: 100, foreground: 300 },
  { pid: 300, parent: 100, group: 300, foreground: 300 },
];
const behindWrapper = { sid: sessionIdOf("claude-session"), pid: 400 };
const exited = { sid: sessionIdOf("antigravity-session"), pid: 500 };

test("an agent a pty wrapper shows from its own terminal stands in the pane, and an exited agent's claim does not", async () => {
  const launch = jest.fn(async () => read(listing));
  const parents = new Map([[400, 300]]);
  const parentOf = async (pid: number): Promise<ParentRead> => {
    const parent = parents.get(pid);
    return parent === undefined ? { kind: "gone" } : { kind: "parent", pid: parent };
  };
  const edges = createTmuxSourceEdges(
    { launch, clock: heldClock(new Date(0)) },
    { terminal: () => wrapped, parentOf },
  );
  expect(await edges.inspect(pane, [exited, behindWrapper])).toEqual({
    kind: "confirmed",
    sid: behindWrapper.sid,
    pid: 400,
    through: 300,
  });
  expect(await edges.inspect(pane, [exited])).toEqual({
    kind: "unknown",
    reason:
      "no reported process in the source pane foreground (500: process 500 has ended)",
  });
  expect(launch).not.toHaveBeenCalled();
});

test("a claim whose parents cannot be read leaves the pane's owner untold, even beside one that stands", async () => {
  const parentOf = async (pid: number): Promise<ParentRead> =>
    pid === 400
      ? { kind: "parent", pid: 300 }
      : { kind: "unavailable", detail: "EACCES" };
  const edges = createTmuxSourceEdges(
    { launch: jest.fn(), clock: heldClock(new Date(0)) },
    { terminal: () => wrapped, parentOf },
  );
  expect(await edges.inspect(pane, [behindWrapper, exited])).toEqual({
    kind: "unknown",
    reason:
      "cannot tell whether process 500 stands in the source pane: process 500's parent cannot be read: EACCES",
  });
});

test("a job outside the pane's foreground stands nowhere, on the pane's tty or behind a wrapper there, and neither does a process off every terminal of the pane", async () => {
  const clock = heldClock(new Date(0));
  const row = (pid: number, parent: number, group: number, tty: string) =>
    `${pid} ${parent} ${group} 300 ${tty}`;
  const listing = [
    row(100, 1, 100, "ttys001"),
    // The foreground: a pty wrapper showing an agent from ttys040.
    row(300, 100, 300, "ttys001"),
    row(400, 300, 400, "ttys040"),
    // A suspended agent on the pane's tty, and a backgrounded wrapper whose
    // agent runs on ttys041.
    row(600, 100, 600, "ttys001"),
    // A background job the foreground wrapper started on the pane's tty.
    row(650, 300, 650, "ttys001"),
    row(700, 100, 700, "ttys001"),
    row(800, 700, 800, "ttys041"),
    // An agent in another terminal altogether.
    row(900, 1, 900, "ttys050"),
  ].join("\n");
  const launch = jest.fn(async () => read(listing));
  const edges = createTmuxSourceEdges({ launch, clock });
  const claim = (pid: number) => ({ sid: sessionIdOf(`s${pid}`), pid });
  const answers = [400, 600, 650, 800, 900, 500].map((pid) =>
    edges.inspect(pane, [claim(pid)]),
  );
  clock.advance(75);
  const outside = (pid: number, why: string) => ({
    kind: "unknown",
    reason: `no reported process in the source pane foreground (${pid}: ${why})`,
  });
  expect(await Promise.all(answers)).toEqual([
    { kind: "confirmed", sid: claim(400).sid, pid: 400, through: 300 },
    outside(600, "process 600 on the pane's tty is outside its foreground"),
    outside(650, "process 650 on the pane's tty is outside its foreground"),
    outside(800, "process 700 on the pane's tty is outside its foreground"),
    outside(900, "process 900's parents end at process 1"),
    outside(500, "process 500 has ended"),
  ]);
  expect(launch).toHaveBeenCalledTimes(1);
});
