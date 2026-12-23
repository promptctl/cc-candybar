// [LAW:behavior-not-structure] The host asks one window helper to watch the
// keyboard for every WebKit session: the clients any of their sites can be
// typed into, each once, told again as they change and only to the helper
// watching now.

import { observable, runInAction } from "mobx";

import type { Client } from "../../src/bar-window/availability";
import { KeyboardFocus, watchedClients } from "../../src/daemon/keyboard-focus";
import type { ClientPanes } from "../../src/daemon/pane-visibility";
import type { HeldSite } from "../../src/daemon/print-sites";

const pane = (id: string): HeldSite => ({
  kind: "pane",
  pane: { socket: "/tmp/t", server: 1, pane: id, truecolor: null },
});
const tmux: ClientPanes = {
  server: 1,
  clients: [
    { pid: 20, tty: "/dev/ttys2", pane: "%7" },
    { pid: 30, tty: "/dev/ttys3", pane: "%9" },
  ],
};
const panesOf = (socket: string) => (socket === "/tmp/t" ? tmux : null);

test("a pane site is watched in every client of its server, a terminal site in its own, each once", () => {
  expect(
    watchedClients(
      [
        pane("%7"),
        pane("%8"),
        { kind: "terminal", pid: 40, tty: "/dev/ttys4" },
        {
          kind: "pane",
          pane: { socket: "/gone", server: 2, pane: "%1", truecolor: null },
        },
        // A pane of an earlier server at the same socket is in none of the
        // clients the socket's server has now.
        {
          kind: "pane",
          pane: { socket: "/tmp/t", server: 9, pane: "%7", truecolor: null },
        },
      ],
      panesOf,
    ),
  ).toEqual([
    { pid: 20, tty: "/dev/ttys2" },
    { pid: 30, tty: "/dev/ttys3" },
    { pid: 40, tty: "/dev/ttys4" },
  ]);
});

test("the watching helper hears each change of the clients, a replaced one is told to watch none, and only the watcher's reports count", () => {
  const clients = observable.box<Client[]>([], { deep: false });
  const lines: string[] = [];
  const focus = new KeyboardFocus(
    (_level, line) => lines.push(line),
    () => clients.get(),
  );
  const first: Client[][] = [];
  const second: Client[][] = [];
  const a = { pid: 20, tty: "/dev/ttys2" };
  focus.watchedBy({ name: "one", watch: (c) => first.push([...c]) });
  runInAction(() => clients.set([a]));
  focus.heard("one", { kind: "at", clients: [a] });
  focus.watchedBy({ name: "two", watch: (c) => second.push([...c]) });
  // A report the replaced helper had in flight is no fact.
  focus.heard("one", { kind: "at", clients: [a] });
  expect(focus.current()).toEqual({
    kind: "none",
    why: "The keyboard watch moved to renderer two",
  });
  runInAction(() => clients.set([]));
  focus.heard("two", { kind: "none", why: "Screen locked" });
  focus.watchedBy(null);
  runInAction(() => clients.set([a]));
  focus.close();
  expect(first).toEqual([[], [a], []]);
  expect(second).toEqual([[a], [], []]);
  expect(lines).toEqual([
    'keyboard none why="No window helper is watching the keyboard"',
    'keyboard none why="The keyboard watch moved to renderer one"',
    "keyboard at 20:/dev/ttys2",
    'keyboard none why="The keyboard watch moved to renderer two"',
    'keyboard none why="Screen locked"',
    'keyboard none why="No WebKit session renders, so no window helper watches the keyboard"',
  ]);
});
