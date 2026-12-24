// [LAW:behavior-not-structure] Where the host holds a request's statusline
// rows: a tmux pane as the request names it, or the terminal device Claude's
// process writes to, read once when the host takes the answer.

import { holdSite, siteKey } from "../../src/daemon/print-sites";

const pane = { socket: "/tmp/tmux", server: 7, pane: "%7", truecolor: null };
const claude = { kind: "terminal", pid: 4242 } as const;

test("a pane is held as the request names it", () => {
  expect(holdSite({ kind: "pane", pane }, undefined)).toEqual({
    kind: "pane",
    pane,
  });
});

test("Claude's terminal is held at the device its process writes to", () => {
  expect(holdSite(claude, () => "/dev/ttys025")).toEqual({
    kind: "terminal",
    pid: 4242,
    tty: "/dev/ttys025",
  });
});

test.each([
  [
    "a host that cannot read process terminals",
    undefined,
    /no process reader that names the terminal/,
  ],
  [
    "a process with no terminal",
    () => null,
    /process 4242 has no terminal/,
  ],
  [
    "a process that is gone",
    () => {
      throw new Error("ESRCH");
    },
    /process 4242 could not be read: ESRCH/,
  ],
])("%s holds no terminal site, and says why", (_what, terminalOf, why) => {
  const held = holdSite(claude, terminalOf);
  expect(held.kind).toBe("refused");
  expect(held.kind === "refused" && held.reason).toMatch(why);
});

// A second Claude started where a first is suspended prints on the same rows.
test("two processes on one device are one site, and a pane is another", () => {
  const on = (pid: number, tty: string) =>
    siteKey({ kind: "terminal", pid, tty });
  expect(on(1, "/dev/ttys1")).toBe(on(2, "/dev/ttys1"));
  expect(on(1, "/dev/ttys1")).not.toBe(on(1, "/dev/ttys2"));
  expect(siteKey({ kind: "pane", pane })).not.toBe(on(1, "/dev/ttys1"));
});
