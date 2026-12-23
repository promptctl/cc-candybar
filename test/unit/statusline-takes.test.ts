// [LAW:behavior-not-structure] Whose rows a pane shows, from the answers
// Claude Code clients took there: one read of the pane's server for each
// change in what its rows are, and a ticket a later read must reach.

import { reaction } from "mobx";

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { StatuslineTakes, type Took } from "../../src/daemon/statusline-takes";

const pane = { socket: "/tmp/tmux", pane: "%7", server: 7, truecolor: null };
const other = { ...pane, pane: "%8" };
const a = sessionIdOf("a");
const b = sessionIdOf("b");

function rig() {
  let read = 0;
  const asked: Array<[string, string]> = [];
  const takes = new StatuslineTakes((socket, why) => {
    asked.push([socket, why]);
    read += 1;
    return { kind: "read", generation: 1, read };
  });
  return { takes, asked };
}

const took = (over: Partial<Took> = {}): Took => ({
  pid: 101,
  session: a,
  pane,
  rows: 1,
  ...over,
});

test("a take binds a pane's rows to its process and conversation, and each change in them asks one read", () => {
  const { takes, asked } = rig();
  expect(takes.taken(pane)).toBeUndefined();
  takes.took(took());
  expect(takes.taken(pane)).toEqual({
    printed: { pid: 101, session: a, rows: 1 },
    heard: { kind: "read", generation: 1, read: 1 },
  });
  // The same rows, however many answers carry them, ask nothing more, and a
  // pane hint that differs only in display capabilities is the same pane.
  takes.took(took());
  takes.took(took({ pane: { ...pane, truecolor: "truecolor" } }));
  // A menu opens and the footer grows; /clear gives the rows another
  // conversation; the process moves to another pane.
  takes.took(took({ rows: 14 }));
  takes.took(took({ rows: 14, session: b }));
  takes.took(took({ rows: 14, session: b, pane: other }));
  expect(asked).toEqual([
    ["/tmp/tmux", 'pane=%7 pid=101 sid="a" rows=1 was=-'],
    ["/tmp/tmux", 'pane=%7 pid=101 sid="a" rows=14 was=pid=101 sid="a" rows=1'],
    [
      "/tmp/tmux",
      'pane=%7 pid=101 sid="b" rows=14 was=pid=101 sid="a" rows=14',
    ],
    ["/tmp/tmux", 'pane=%8 pid=101 sid="b" rows=14 was=-'],
  ]);
  expect(takes.taken(other)?.heard).toEqual({
    kind: "read",
    generation: 1,
    read: 4,
  });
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
  takes.took(took({ pid: 202, session: b, pane: other }));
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
  takes.took(took({ pid: 202, session: b, pane: other }));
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
    takes.took(took({ pid: 1000 + n, pane: { ...pane, pane: `%${100 + n}` } }));
    // The first pane's process draws on every tick, unchanged.
    takes.took(took());
  }
  expect(takes.taken(pane)?.printed.pid).toBe(101);
  expect(takes.taken({ ...pane, pane: "%100" })).toBeUndefined();
});
