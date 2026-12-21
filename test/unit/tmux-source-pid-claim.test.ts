import { createTmuxSourceEdges } from "../../src/daemon/tmux-source-edge";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { LaunchResult } from "../../src/proc/launcher";
import { heldClock } from "../helpers/held-clock";

const pane = { pid: 100, tty: "/dev/ttys001" };
const claim = { sid: sessionIdOf("muse-session"), pid: 200 };
const listing = [
  "100 1 100 100 ttys001 Mon Dec  9 14:00:00 2026",
  "200 100 100 100 ttys001 Mon Dec  9 14:00:01 2026",
].join("\n");
const read = (stdout: string): LaunchResult => ({
  ok: true,
  stdout,
  stderr: "",
  exitCode: 0,
});

test("nearby checks share one read and decide each pane and claim independently", async () => {
  const clock = heldClock(new Date(0));
  const crowded = Array.from(
    { length: 129 },
    (_, i) => `${500 + i} 500 500 500 ttys002 Mon Dec  9 14:00:01 2026`,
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
  first.resolve(read(listing));
  expect(await before).toEqual({ kind: "confirmed", sid: claim.sid });
  expect((await after).kind).toBe("unknown");
});
