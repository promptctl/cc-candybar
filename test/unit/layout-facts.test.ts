import {
  CLIENT_FIELDS,
  PANE_FIELDS,
  readRows,
} from "../../src/bar-window/layout-facts";

const pane = (floating: string, lines: string) =>
  `%0|$0|@0|0|0|80|24|0|1|1|${floating}|${lines}`;
const client = (position: string, status: string) =>
  `/dev/ttys001|42|$0|@0|0|0|0|${position}|${status}`;

test("a pane's border style and a client's status are read as tmux spells them", () => {
  expect(readRows(PANE_FIELDS, pane("1", "none"))).toMatchObject([
    { floating: true, borderLines: "none" },
  ]);
  expect(readRows(CLIENT_FIELDS, client("top", "off"))).toMatchObject([
    { statusPosition: "top", statusRows: 0 },
  ]);
  expect(readRows(CLIENT_FIELDS, client("bottom", "3"))).toMatchObject([
    { statusPosition: "bottom", statusRows: 3 },
  ]);
});

test("a word tmux never prints for a fact is refused, naming the fact", () => {
  expect(() => readRows(PANE_FIELDS, pane("1", "dotted"))).toThrow(
    /pane-border-lines/,
  );
  expect(() => readRows(CLIENT_FIELDS, client("middle", "on"))).toThrow(
    /status-position/,
  );
  expect(() => readRows(PANE_FIELDS, pane("", "single"))).toThrow(
    /pane_floating_flag/,
  );
});
