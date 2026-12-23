// [LAW:behavior-not-structure] What the window helper reports is read as it
// means: a terminal it measured, and the clients macOS shows the keyboard in,
// or why it is in none of them. A report the host cannot read is refused.

import {
  readAvailability,
  readKeyboardAt,
} from "../../src/bar-window/availability";

const client = { pid: 20, tty: "/dev/ttys2" };
const grid = { ...client, state: "visible", columns: 80, rows: 24 };

test("a measured terminal is read with its grid", () => {
  expect(readAvailability(grid)).toEqual({
    kind: "availability",
    ...grid,
    state: "measured",
  });
});

test("the keyboard in a watched client's tab is read as there", () => {
  expect(readKeyboardAt({ clients: [client], why: "" })).toEqual({
    kind: "at",
    clients: [client],
  });
});

test("the keyboard in no watched client is read with the helper's reason", () => {
  expect(
    readKeyboardAt({ clients: [], why: "Keyboard focus is in Safari" }),
  ).toEqual({ kind: "none", why: "Keyboard focus is in Safari" });
});

test.each([
  ["a client with no terminal", { clients: [{ pid: 20 }], why: "" }],
  ["no reason field", { clients: [client] }],
  ["no clients and no reason", { clients: [], why: "" }],
  ["clients and a reason", { clients: [client], why: "Screen locked" }],
])("a keyboard report with %s is refused", (_what, report) => {
  expect(() => readKeyboardAt(report)).toThrow("Invalid keyboard report");
});
