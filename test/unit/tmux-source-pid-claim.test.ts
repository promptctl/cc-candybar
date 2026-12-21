import { createTmuxSourceEdges } from "../../src/daemon/tmux-source-edge";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { LaunchResult } from "../../src/proc/launcher";
import { heldClock } from "../helpers/held-clock";

const pane = { pid: 100, tty: "/dev/ttys001" };
const claim = { sid: sessionIdOf("muse-session"), pid: 200 };
const listing = ["100 1 100 100 ttys001", "200 100 100 100 ttys001"].join("\n");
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
    { terminal },
  );
  expect((await edges.inspect(pane, [claim])).kind).toBe("unknown");
  expect(await edges.inspect(pane, [claim])).toEqual({
    kind: "confirmed",
    sid: claim.sid,
  });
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
  expect(await present).toEqual({ kind: "confirmed", sid: claim.sid });
  expect((await outside).kind).toBe("unknown");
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
  expect(await before).toEqual({ kind: "confirmed", sid: claim.sid });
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
  const edges = createTmuxSourceEdges({ launch, clock }, { terminals });
  const a = edges.inspect(pane, [claim]);
  const b = edges.inspect({ ...pane, tty: "/dev/pts/9" }, [claim]);
  clock.advance(75);
  expect(await a).toEqual({ kind: "confirmed", sid: claim.sid });
  expect((await b).kind).toBe("unknown");
  expect(terminals).toHaveBeenCalledTimes(1);
  expect(launch).not.toHaveBeenCalled();
});
