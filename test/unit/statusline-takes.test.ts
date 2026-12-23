// [LAW:behavior-not-structure] Whose rows a site shows, from the answers
// Claude Code clients took there: one read of the site for each change in
// what its rows are, and a ticket a later read must reach.

import { reaction } from "mobx";

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import type { HeldSite } from "../../src/daemon/print-sites";
import { StatuslineTakes, type Took } from "../../src/daemon/statusline-takes";
import type { TmuxHint } from "../../src/tmux-hint";

const at = (pane: TmuxHint): HeldSite => ({ kind: "pane", pane });
const hint = { socket: "/tmp/tmux", pane: "%7", server: 7, truecolor: null };
const pane = at(hint);
const other = at({ ...hint, pane: "%8" });
const a = sessionIdOf("a");
const b = sessionIdOf("b");

// Each take asks one read; `hear(n)` says the reads through the nth have
// been heard.
function rig() {
  let read = 0;
  let through = 0;
  const asked: Array<[string, string]> = [];
  const takes = new StatuslineTakes((site, why) => {
    const socket = site.kind === "pane" ? site.pane.socket : site.tty;
    asked.push([socket, why]);
    const mine = ++read;
    return () => through >= mine;
  });
  const hear = (n: number) => {
    through = n;
  };
  return { takes, asked, hear };
}

const took = (over: Partial<Took> = {}): Took => ({
  pid: 101,
  session: a,
  site: pane,
  rows: 1,
  ...over,
});

test("a take binds a pane's rows to its process and conversation, and each change in them asks one read", () => {
  const { takes, asked, hear } = rig();
  expect(takes.taken(pane)).toBeUndefined();
  expect(takes.took(took())).toBe(true);
  expect(takes.taken(pane)?.printed).toEqual({ pid: 101, session: a, rows: 1 });
  // The same rows, however many answers carry them, ask nothing more and
  // change nothing, and a pane hint that differs only in display
  // capabilities is the same pane.
  expect(takes.took(took())).toBe(false);
  takes.took(took({ site: at({ ...hint, truecolor: "truecolor" }) }));
  // A menu opens and the footer grows: the rows change, their conversation
  // does not. /clear gives the rows another conversation; the process moves
  // to another pane.
  expect(takes.took(took({ rows: 14 }))).toBe(false);
  expect(takes.took(took({ rows: 14, session: b }))).toBe(true);
  takes.took(took({ rows: 14, session: b, site: other }));
  expect(asked).toEqual([
    ["/tmp/tmux", 'pane=%7 pid=101 sid="a" rows=1 was=-'],
    ["/tmp/tmux", 'pane=%7 pid=101 sid="a" rows=14 was=pid=101 sid="a" rows=1'],
    [
      "/tmp/tmux",
      'pane=%7 pid=101 sid="b" rows=14 was=pid=101 sid="a" rows=14',
    ],
    ["/tmp/tmux", 'pane=%8 pid=101 sid="b" rows=14 was=-'],
  ]);
  // The pane's rows are the take's once the read it asked is heard.
  const heard = takes.taken(other)?.heard;
  hear(3);
  expect(heard?.()).toBe(false);
  hear(4);
  expect(heard?.()).toBe(true);
});

test("a pane's rows are its last take's, so a process that comes back to it takes them back", () => {
  const { takes, asked } = rig();
  takes.took(took());
  // A second Claude runs in the pane while the first is suspended, then exits.
  takes.took(took({ pid: 202, session: b }));
  expect(takes.taken(pane)?.printed).toEqual({ pid: 202, session: b, rows: 1 });
  // The first resumes and prints exactly what it printed before.
  takes.took(took());
  expect(takes.taken(pane)?.printed).toEqual({ pid: 101, session: a, rows: 1 });
  expect(asked).toHaveLength(3);
});

test("a client that names no process still takes the pane's rows from the last", () => {
  const { takes } = rig();
  takes.took(took());
  takes.took(took({ pid: null, session: b }));
  expect(takes.taken(pane)?.printed).toEqual({
    pid: null,
    session: b,
    rows: 1,
  });
});

test("an unchanged take wakes no reader, and each pane keeps its own", () => {
  const { takes } = rig();
  takes.took(took());
  takes.took(took({ pid: 202, session: b, site: other }));
  const seen: string[] = [];
  const stop = reaction(
    () => takes.taken(pane)?.printed.session,
    (session) => seen.push(String(session)),
  );
  const woke: number[] = [];
  const stopAll = reaction(
    () => takes.taken(pane),
    () => woke.push(1),
  );
  takes.took(took());
  takes.took(took({ pid: 202, session: b, site: other }));
  expect(woke).toEqual([]);
  takes.took(took({ session: b }));
  expect(seen).toEqual(["b"]);
  expect(takes.taken(other)?.printed.pid).toBe(202);
  stop();
  stopAll();
});

test("a pane still printing keeps its take however many other panes print after it", () => {
  const { takes } = rig();
  takes.took(took());
  for (let n = 0; n < 300; n += 1) {
    takes.took(
      took({ pid: 1000 + n, site: at({ ...hint, pane: `%${100 + n}` }) }),
    );
    // The first pane's process draws on every tick, unchanged.
    takes.took(took());
  }
  expect(takes.taken(pane)?.printed.pid).toBe(101);
  expect(takes.taken(at({ ...hint, pane: "%100" }))).toBeUndefined();
});

test("a terminal's rows are its device's, whichever Claude process prints on it", () => {
  const { takes, asked } = rig();
  const tab = (pid: number, tty = "/dev/ttys025"): HeldSite => ({
    kind: "terminal",
    pid,
    tty,
  });
  takes.took(took({ site: tab(101) }));
  // A second Claude starts in the tab while the first is suspended: the
  // tab's rows are its.
  takes.took(took({ pid: 202, session: b, site: tab(202) }));
  expect(takes.taken(tab(101))?.printed).toEqual({
    pid: 202,
    session: b,
    rows: 1,
  });
  // Another tab keeps its own rows, and nothing a pane holds.
  takes.took(took({ pid: 303, site: tab(303, "/dev/ttys026") }));
  expect(takes.taken(tab(101))?.printed.pid).toBe(202);
  expect(takes.taken(pane)).toBeUndefined();
  expect(asked.map(([device]) => device)).toEqual([
    "/dev/ttys025",
    "/dev/ttys025",
    "/dev/ttys026",
  ]);
});
