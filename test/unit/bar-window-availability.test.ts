// [LAW:behavior-not-structure] A terminal the helper sees with its grid always
// says where the keyboard is, so the host never reads a missing answer as one.

import { readAvailability } from "../../src/bar-window/availability";

const client = { pid: 4242, tty: "/dev/ttys001" };
const grid = { ...client, state: "visible", columns: 80, rows: 24 };

test.each(["focused", "elsewhere", "unknown"] as const)(
  "a measured terminal with keyboard focus %s is read with it",
  (keyboard) => {
    expect(readAvailability({ ...grid, keyboard })).toEqual({
      kind: "availability",
      ...grid,
      state: "measured",
      keyboard,
    });
  },
);

test.each([
  ["no keyboard focus", {}],
  ["a keyboard focus the host does not know", { keyboard: "half" }],
])("a measured terminal with %s is refused", (_what, extra) => {
  expect(() => readAvailability({ ...grid, ...extra })).toThrow(
    "Invalid native terminal availability",
  );
});
