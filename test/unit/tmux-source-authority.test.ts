import {
  TmuxSourceAuthority,
  type SourceClaim,
  type SourceEdges,
} from "../../src/daemon/tmux-source-authority";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import {
  foregroundMembers,
  processesByTty,
} from "../../src/daemon/tmux-source-edge";
import type { PaneProcess } from "../../src/daemon/pane-visibility";

const source = {
  socket: "/private/one",
  pane: "%0",
  server: 1,
  truecolor: null,
};
const other = { ...source, socket: "/private/two" };
const process = { pid: 51, tty: "/dev/pts/8" };
const view = (pid: number, p: PaneProcess | null = process) => ({
  serverPid: pid,
  panes: new Map([["%0", { process: p }]]),
});
const A = sessionIdOf("old"),
  B = sessionIdOf("cleared"),
  TOOL = sessionIdOf("tool");

function fixture() {
  const confirmed = jest.fn();
  const log = jest.fn();
  const inspected: SourceClaim[][] = [];
  const inspect: SourceEdges["inspect"] = async (pane, claims) => {
    inspected.push([...claims]);
    const claim = claims.find((c) => c.pid === pane.pid);
    return claim
      ? { kind: "confirmed", sid: claim.sid, pid: claim.pid, through: claim.pid }
      : { kind: "unknown", reason: "no matching candidate" };
  };
  const deps: SourceEdges = { inspect };
  const authority = new TmuxSourceAuthority({ ...deps, confirmed, log });
  return { authority, confirmed, log, inspected, deps };
}

test("a genuine clear takes the pane on the new session's first report, and unrelated claims do not disturb it", async () => {
  const { authority: a, confirmed, inspected, log } = fixture();
  a.report(source, { sid: A, pid: 51 }); // Cold saved preference.
  a.observed(source.socket, view(1));
  await a.report(source, { sid: A, pid: 51 });
  expect(a.session(source)).toBe(A);
  a.report(source, { sid: TOOL, pid: 91 });
  await a.report(source, { sid: A, pid: 91 });
  expect(a.session(source)).toBe(A);
  // The same process now shows a new session: its next report replaces
  // the session it named for that process, and the pane follows.
  await a.report(source, { sid: B, pid: 51 });
  await a.report(source, { sid: TOOL, pid: 91 });
  expect(a.session(source)).toBe(B);
  expect(confirmed.mock.calls).toEqual([
    [source, A],
    [source, B],
  ]);
  const before = inspected.length;
  a.report(source, { sid: B, pid: 51 });
  a.observed(source.socket, view(1));
  expect(inspected).toHaveLength(before);
  a.release(source);
  expect(a.session(source)).toBeNull();
  // [LAW:nothing-unseen] Each change of owner says who held the pane and
  // what decided it.
  expect(
    log.mock.calls
      .filter(([, line]) => line.includes(": owner "))
      .map(([level, line]) => [level, line.replace(/^source .*?: owner /, "")]),
  ).toEqual([
    ["info", 'sid="old" was=none: process 51 stands in the pane through process 51'],
    ["info", 'sid="cleared" was="old": process 51 stands in the pane through process 51'],
    ["info", 'none was="cleared": the pane is released'],
  ]);
});

test("a new server, changed pane root or retired observer invalidates an outstanding lookup, and the new server's pane is another source", async () => {
  const reads: ReturnType<
    typeof Promise.withResolvers<Awaited<ReturnType<SourceEdges["inspect"]>>>
  >[] = [];
  const second = Promise.withResolvers<void>();
  const confirmed = jest.fn();
  const a = new TmuxSourceAuthority({
    confirmed,
    log: jest.fn(),
    inspect: async () => {
      const result =
        Promise.withResolvers<Awaited<ReturnType<SourceEdges["inspect"]>>>();
      reads.push(result);
      if (reads.length === 2) second.resolve();
      return result.promise;
    },
  });
  const replacement = { ...source, server: 2 };
  a.observed(source.socket, view(1));
  const accepted = a.report(source, { sid: A, pid: 51 });
  a.observed(source.socket, null);
  a.observed(source.socket, view(2));
  // The pane id `%0` is the replacement's now: the first server's source has no pane.
  expect([...a.candidates(source)]).toEqual([]);
  reads[0]!.resolve({ kind: "confirmed", sid: A, pid: 51, through: 51 });
  await accepted;
  expect(confirmed).not.toHaveBeenCalled();
  const adopted = a.report(replacement, { sid: A, pid: 51 });
  await second.promise;
  reads[1]!.resolve({ kind: "confirmed", sid: A, pid: 51, through: 51 });
  await adopted;
  expect(confirmed.mock.calls).toEqual([[replacement, A]]);
  expect(a.session(replacement)).toBe(A);
  expect(a.session(source)).toBeNull();
  a.observed(other.socket, view(2));
  expect(a.session(other)).toBeNull();
  a.observed(source.socket, view(2, { pid: 88, tty: "/dev/pts/9" }));
  expect(confirmed.mock.calls.at(-1)).toEqual([replacement, null]);
  const interrupted = a.report(replacement, { sid: A, pid: 51 });
  a.close();
  reads[2]!.resolve({ kind: "confirmed", sid: B, pid: 51, through: 51 });
  await interrupted;
  expect(a.session(replacement)).toBeNull();
});

test("only foreground descendants on the full source tty can own the pane", async () => {
  const row = (pid: number, parent: number, grp: number, tty = "pts/8") =>
    `${pid} ${parent} ${grp} 62 ${tty}`;
  const listing = [
    row(51, 1, 51),
    row(62, 51, 62),
    row(63, 62, 62),
    row(64, 62, 65),
    row(65, 62, 62, "pts/18"),
    row(66, 1, 62),
  ].join("\n");
  const table = processesByTty(listing);
  const found = await foregroundMembers(process, table);
  expect(found.ok && [...found.foreground]).toEqual([62, 63]);
  expect(await foregroundMembers({ pid: 51, tty: "/dev/pts/18" }, table)).toEqual({
    ok: false,
    reason: "source pane root has no matching foreground tty",
  });
});

test("a listing that cannot be read answers with its cause", async () => {
  expect(
    await foregroundMembers(process, processesByTty("51 1 51 not-a-row")),
  ).toEqual({
    ok: false,
    reason: "invalid source tty process metadata",
  });
  const crowded = Array.from(
    { length: 129 },
    (_, i) => `${51 + i} 51 51 51 pts/8`,
  );
  expect(
    await foregroundMembers(process, processesByTty(crowded.join("\n"))),
  ).toEqual({
    ok: false,
    reason: "too many processes on the source tty",
  });
});

test("a pane that runs no process holds no Claude, so nothing is inspected and its interest ends", async () => {
  const { authority: a, confirmed, inspected } = fixture();
  a.observed(source.socket, view(1, null));
  await a.report(source, { sid: A, pid: 51 });
  expect(inspected).toEqual([]);
  expect(confirmed).not.toHaveBeenCalled();
  expect(a.session(source)).toBeNull();
  expect([...a.candidates(source)]).toEqual([]);
});

test("candidate interest survives unknown topology but ends on positive removal or release", async () => {
  const { authority: a } = fixture();
  await a.report(source, { sid: A, pid: 51 });
  expect([...a.candidates(source)]).toEqual([A]);
  expect([...a.candidates(source, true)]).toEqual([]);
  a.observed(source.socket, view(1));
  await a.report(source, { sid: A, pid: 51 });
  expect([...a.candidates(source)]).toEqual([A]);
  a.observed(source.socket, null);
  expect([...a.candidates(source, true)]).toEqual([A]);
  a.observed(source.socket, { serverPid: 1, panes: new Map() });
  expect([...a.candidates(source)]).toEqual([]);
  a.release(source);
  a.observed(source.socket, view(2));
  expect([...a.candidates(source)]).toEqual([]);
});

test("a retry checks its own claim even when another invocation already established the same session", async () => {
  const { authority: a, inspected, log } = fixture();
  a.observed(source.socket, view(1));
  const claim: SourceClaim = { sid: A, pid: process.pid };
  await a.report(source, claim);
  expect(a.session(source)).toBe(A);
  expect(await a.verifies(source, { ...claim, pid: 99 })).toBe(false);
  expect(inspected.at(-1)).toEqual([{ ...claim, pid: 99 }]);
  // The retry's cause reaches the daemon log.
  expect(log).toHaveBeenLastCalledWith(
    "warn",
    expect.stringContaining("no matching candidate"),
  );
  expect(await a.verifies(source, claim)).toBe(true);
  a.release(source);
  expect(await a.verifies(source, claim)).toBe(false);
});

test("a repeated report can recover a failed foreground lookup", async () => {
  const { deps, confirmed } = fixture();
  const inspect = jest
    .fn(deps.inspect)
    .mockResolvedValueOnce({ kind: "unknown", reason: "tty lookup failed" });
  const authority = new TmuxSourceAuthority({
    ...deps,
    inspect,
    confirmed,
    log: jest.fn(),
  });
  authority.observed(source.socket, view(1));
  await authority.report(source, { sid: A, pid: 51 });
  expect(authority.session(source)).toBeNull();
  await authority.report(source, { sid: A, pid: 51 });
  expect(authority.session(source)).toBe(A);
  await authority.report(source, { sid: A, pid: 51 });
  expect(inspect).toHaveBeenCalledTimes(2);
  authority.close();
});

test("a full history of unproven reports still admits a genuine new owner", async () => {
  const { authority, inspected } = fixture();
  for (let index = 0; index < 300; index++)
    await authority.report(source, {
      sid: sessionIdOf("unresolved-" + index),
      pid: 91,
    });
  authority.observed(source.socket, view(1));
  await authority.report(source, { sid: A, pid: 51 });
  expect(authority.session(source)).toBe(A);
  expect(inspected.at(-1)!.length).toBeLessThan(300);
  authority.close();
});

test("a session whose agent ended gives up the pane it owns and claims nothing, while another session's claims stand", async () => {
  const { authority: a, confirmed } = fixture();
  a.observed(source.socket, view(1));
  await a.report(source, { sid: A, pid: 51 });
  a.report(source, { sid: TOOL, pid: 91 });
  expect(a.session(source)).toBe(A);
  a.sessionsEnded(new Set([A]));
  expect(a.session(source)).toBeNull();
  expect(confirmed.mock.calls).toEqual([
    [source, A],
    [source, null],
  ]);
  expect(a.candidates(source)).toEqual(new Set([TOOL]));
});

test("a session's end reads again only the panes it claimed or owned", async () => {
  const { authority: a, inspected } = fixture();
  a.observed(source.socket, view(1));
  a.observed(other.socket, view(1));
  await a.report(source, { sid: A, pid: 51 });
  await a.report(other, { sid: TOOL, pid: 51 });
  const otherOwner = a.session(other);
  expect(a.candidates(other)).toEqual(new Set([TOOL]));
  inspected.length = 0;
  a.sessionsEnded(new Set([A]));
  expect(inspected).toEqual([]);
  expect(a.session(other)).toBe(otherOwner);
  expect(a.candidates(other)).toEqual(new Set([TOOL]));
});

test("a read under way when its session ended does not hand the pane to it", async () => {
  const read =
    Promise.withResolvers<Awaited<ReturnType<SourceEdges["inspect"]>>>();
  const confirmed = jest.fn();
  const a = new TmuxSourceAuthority({
    confirmed,
    log: jest.fn(),
    inspect: () => read.promise,
  });
  a.observed(source.socket, view(1));
  const reported = a.report(source, { sid: A, pid: 51 });
  a.sessionsEnded(new Set([A]));
  read.resolve({ kind: "confirmed", sid: A, pid: 51, through: 51 });
  await reported;
  expect(a.session(source)).toBeNull();
  expect(confirmed).not.toHaveBeenCalled();
});

test("two agents can prove the same conversation, and moving one releases only its own former pane", async () => {
  const { authority: a } = fixture();
  const moved = { ...source, socket: "/private/three" };
  a.observed(source.socket, view(1));
  a.observed(other.socket, view(1, { ...process, pid: 52 }));
  await a.report(source, { sid: A, pid: 51 });
  await a.report(other, { sid: A, pid: 52 });
  expect([a.session(source), a.session(other)]).toEqual([A, A]);
  a.observed(moved.socket, view(1));
  await a.report(moved, { sid: A, pid: 51 });
  expect([a.session(source), a.session(other), a.session(moved)]).toEqual([
    null,
    A,
    A,
  ]);
  await a.report(moved, { sid: B, pid: 51 });
  expect([a.session(other), a.session(moved)]).toEqual([A, B]);
});
