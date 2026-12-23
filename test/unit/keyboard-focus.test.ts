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
      ],
      panesOf,
    ),
  ).toEqual([
    { pid: 20, tty: "/dev/ttys2" },
    { pid: 30, tty: "/dev/ttys3" },
    { pid: 40, tty: "/dev/ttys4" },
  ]);
});

test("the watching helper hears each change of the clients, and a replaced one stops hearing", () => {
  const clients = observable.box<Client[]>([], { deep: false });
  const lines: string[] = [];
  const focus = new KeyboardFocus(
    (_level, line) => lines.push(line),
    () => clients.get(),
  );
  const first: Client[][] = [];
  const second: Client[][] = [];
  const a = { pid: 20, tty: "/dev/ttys2" };
  focus.watchedBy((c) => first.push([...c]));
  runInAction(() => clients.set([a]));
  focus.watchedBy((c) => second.push([...c]));
  runInAction(() => clients.set([]));
  focus.close();
  runInAction(() => clients.set([a]));
  expect(first).toEqual([[], [a]]);
  expect(second).toEqual([[a], []]);
  focus.heard({ kind: "at", clients: [a] });
  expect(focus.current()).toEqual({ kind: "at", clients: [a] });
  expect(lines).toEqual([
    'keyboard none why="No window helper is watching the keyboard"',
  ]);
});
