import {
  CLIENT_FIELDS,
  PANE_FIELDS,
  readRows,
} from "../../src/bar-window/layout-facts";

const pane = (border: string) => `%0|$0|@0|0|0|80|24|0|1|1|${border}`;
const client = (position: string, status: string) =>
  `/dev/ttys001|42|$0|@0|0|0|0|${position}|${status}`;

test.each([
  ["", "tiled"],
  ["none", "borderless"],
  ["single", "bordered"],
  // A style a later tmux adds still draws a cell.
  ["zigzag", "bordered"],
])("a pane printing border %j is %s", (border, floating) => {
  expect(readRows(PANE_FIELDS, pane(border))).toMatchObject([{ floating }]);
});

test("a client's status is read as tmux spells it", () => {
  expect(readRows(CLIENT_FIELDS, client("top", "off"))).toMatchObject([
    { statusPosition: "top", statusRows: 0 },
  ]);
  expect(readRows(CLIENT_FIELDS, client("bottom", "3"))).toMatchObject([
    { statusPosition: "bottom", statusRows: 3 },
  ]);
});

test("a word tmux never prints for a closed fact is refused, naming it", () => {
  expect(() => readRows(CLIENT_FIELDS, client("middle", "on"))).toThrow(
    /status-position/,
  );
  expect(() => readRows(PANE_FIELDS, "%0|$0|@0|0|0|80|24|x|1|1|")).toThrow(
    /window_zoomed_flag/,
  );
});
