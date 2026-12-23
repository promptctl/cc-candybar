// [LAW:behavior-not-structure] Whose rows a pane shows, from the answers each
// Claude Code process's client took: one read of the pane's server for each
// change in what its rows are, and a ticket a later read must reach.

import { reaction } from "mobx";

import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { StatuslineTakes, type Took } from "../../src/daemon/statusline-takes";

const pane = { socket: "/tmp/tmux", pane: "%7", server: 7, truecolor: null };
const a = sessionIdOf("a");
const b = sessionIdOf("b");

function rig() {
  let read = 0;
  const asked: Array<[string, string]> = [];
  const takes = new StatuslineTakes((socket, why) => {
    asked.push([socket, why]);
    read += 1;
    return { generation: 1, read };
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

test("a take binds its process's rows to its conversation, and each change in them asks one read", () => {
  const { takes, asked } = rig();
  expect(takes.owner(pane)).toBeUndefined();
  takes.took(took());
  expect(takes.owner(pane)).toEqual({
    pid: 101,
    take: { session: a, pane, rows: 1, heard: { generation: 1, read: 1 } },
  });
  // The same rows, however many answers carry them, ask nothing more.
  takes.took(took());
  takes.took(took());
  // A menu opens and the footer grows; /clear gives the rows another
  // conversation; the process moves to another pane.
  takes.took(took({ rows: 14 }));
  takes.took(took({ rows: 14, session: b }));
  takes.took(took({ rows: 14, session: b, pane: { ...pane, pane: "%8" } }));
  expect(asked).toEqual([
    ["/tmp/tmux", 'pid=101 sid="a" pane=%7 rows=1 was=-'],
    ["/tmp/tmux", 'pid=101 sid="a" pane=%7 rows=14 was=1'],
    ["/tmp/tmux", 'pid=101 sid="b" pane=%7 rows=14 was=14'],
    ["/tmp/tmux", 'pid=101 sid="b" pane=%8 rows=14 was=14'],
  ]);
  expect(takes.owner({ ...pane, pane: "%8" })?.take.heard).toEqual({
    generation: 1,
    read: 4,
  });
  expect(takes.owner(pane)).toBeUndefined();
});

test("a pane's rows are the newest take's there, so a process that exited leaves them to its successor", () => {
  const { takes } = rig();
  takes.took(took());
  takes.took(took({ pid: 202, session: b }));
  expect(takes.owner(pane)).toMatchObject({ pid: 202, take: { session: b } });
  // The old process drawing again is a take of its own, and newest.
  takes.took(took({ rows: 2 }));
  expect(takes.owner(pane)).toMatchObject({ pid: 101, take: { session: a } });
});

test("two processes keep their own takes, and an unchanged take wakes no reader", () => {
  const { takes } = rig();
  takes.took(took());
  takes.took(took({ pid: 202, session: b, pane: { ...pane, pane: "%8" } }));
  const seen: string[] = [];
  const stop = reaction(
    () => takes.owner(pane)?.take.session,
    (session) => seen.push(String(session)),
  );
  const woke: number[] = [];
  const stopAll = reaction(
    () => takes.owner(pane),
    () => woke.push(1),
  );
  takes.took(took());
  takes.took(took({ pid: 202, session: b, pane: { ...pane, pane: "%8" } }));
  expect(woke).toEqual([]);
  takes.took(took({ session: b }));
  expect(seen).toEqual(["b"]);
  expect(takes.owner({ ...pane, pane: "%8" })?.pid).toBe(202);
  stop();
  stopAll();
});
