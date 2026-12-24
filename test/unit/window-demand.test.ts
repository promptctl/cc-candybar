// [LAW:behavior-not-structure] The places WebKit sessions print at are each
// listed once: two conversations in one pane are one place, while two Claude
// processes on one terminal are two clients the keyboard watch resolves apart.

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { WindowDemands } from "../../src/daemon/window-demand";

const pane = { socket: "/tmp/t", server: 1, pane: "%7", truecolor: null };

test("two conversations in one pane are one site", () => {
  const demands = new WindowDemands(true);
  demands.declare(
    new Map([
      [sessionIdOf("s1"), { target: { kind: "pane", pane } }],
      [sessionIdOf("s3"), { target: { kind: "pane", pane } }],
    ] as const),
  );
  expect(demands.sites()).toEqual([{ kind: "pane", pane }]);
});

test("a terminal is listed once for each Claude process printing there", () => {
  const demands = new WindowDemands(true);
  const old = { kind: "terminal", pid: 40, tty: "/dev/ttys4" } as const;
  const resumed = { ...old, pid: 41 };
  demands.declare(
    new Map([
      [sessionIdOf("s1"), { target: old }],
      [sessionIdOf("s2"), { target: old }],
      [sessionIdOf("s3"), { target: resumed }],
    ] as const),
  );
  expect(demands.sites()).toEqual([old, resumed]);
});
