// One display shows the bar: moving it between renderers shows it on the new
// one only once the old one's window says it is clear.

import { DisplayBinding, type Display } from "../../src/daemon/window-binding";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const a = sessionIdOf("a");
const b = sessionIdOf("b");
const client = { pid: 20, tty: "/dev/ttys2", statusline: "screen" } as const;

function rig() {
  // What each renderer's display was told, in order.
  const told: string[] = [];
  const displays = new Map<string, Display>();
  const start = (name: string) =>
    displays.set(name, {
      panels: (sessions) => told.push(`${name} panels ${sessions.join(",")}`),
      observe: (clients) =>
        told.push(`${name} observe ${clients.map((c) => c.tty).join(",")}`),
    });
  const binding = new DisplayBinding<string>(
    () => {},
    (name) => displays.get(name),
  );
  return { told, start, binding };
}

test("a display moving between its own sessions needs no wait", () => {
  const { told, start, binding } = rig();
  start("one");
  binding.bind({ renderer: "one", session: a, clients: [client] });
  binding.bind({ renderer: "one", session: b, clients: [client] });
  expect(told).toEqual([
    "one observe /dev/ttys2",
    "one panels a",
    "one observe /dev/ttys2",
    "one panels b",
  ]);
});

test("the bar moves to another renderer only once the old window is clear, and back the same way", () => {
  const { told, start, binding } = rig();
  start("one");
  start("two");
  binding.bind({ renderer: "one", session: a, clients: [client] });
  told.length = 0;
  binding.bind({ renderer: "two", session: b, clients: [client] });
  // The old display lets go; the new one is told nothing yet.
  expect(told).toEqual(["one observe ", "one panels "]);
  // Another renderer clearing frees nothing.
  binding.cleared("three");
  expect(told).toHaveLength(2);
  binding.cleared("one");
  expect(told.slice(2)).toEqual(["two observe /dev/ttys2", "two panels b"]);
  told.length = 0;
  // Back to the first: it waits for the second's window in turn.
  binding.bind({ renderer: "one", session: a, clients: [client] });
  expect(told).toEqual(["two observe ", "two panels "]);
  binding.cleared("two");
  expect(told.slice(2)).toEqual(["one observe /dev/ttys2", "one panels a"]);
});

test("a binding moved on before the old window clears goes straight to its latest target", () => {
  const { told, start, binding } = rig();
  start("one");
  start("two");
  binding.bind({ renderer: "one", session: a, clients: [] });
  binding.bind({ renderer: "two", session: b, clients: [] });
  // Back on the first renderer before its window said it was clear: it
  // shows a again without waiting on itself.
  binding.bind({ renderer: "one", session: a, clients: [] });
  expect(told.slice(-2)).toEqual(["one observe ", "one panels a"]);
  told.length = 0;
  binding.cleared("one");
  expect(told).toEqual([]);
});

test("a target on a renderer with no window shows nothing, and the next target with one shows", () => {
  const { told, start, binding } = rig();
  start("two");
  binding.bind({ renderer: "one", session: a, clients: [client] });
  expect(told).toEqual([]);
  binding.bind({ renderer: "two", session: a, clients: [client] });
  expect(told).toEqual(["two observe /dev/ttys2", "two panels a"]);
});

test("unbound, the display shows nothing", () => {
  const { told, start, binding } = rig();
  start("one");
  binding.bind({ renderer: "one", session: a, clients: [] });
  told.length = 0;
  binding.bind(null);
  expect(told).toEqual(["one observe ", "one panels "]);
});
