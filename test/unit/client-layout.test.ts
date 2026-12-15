// [LAW:behavior-not-structure] A client's row read as tmux spells its status:
// the rows its status line takes, where it sits, and a word tmux never prints
// refused.

import { readClientLayout } from "../../src/tmux-layout";

const client = (position: string, status: string) =>
  `/dev/ttys001|42|$0|@0|0|0|0|${position}|${status}`.split("|");

test("a client's status is read as tmux spells it", () => {
  expect(readClientLayout(client("top", "off"))).toMatchObject({
    statusPosition: "top",
    statusRows: 0,
  });
  expect(readClientLayout(client("bottom", "on"))).toMatchObject({
    statusPosition: "bottom",
    statusRows: 1,
  });
  expect(readClientLayout(client("bottom", "3"))).toMatchObject({
    statusPosition: "bottom",
    statusRows: 3,
  });
});

test("a word tmux never prints for a closed fact is refused", () => {
  expect(() => readClientLayout(client("middle", "on"))).toThrow(
    /status position/,
  );
  expect(() => readClientLayout(client("top", "maybe"))).toThrow(/count/);
  expect(() =>
    readClientLayout("/dev/ttys001|42|$0|@0|x|0|0|top|on".split("|")),
  ).toThrow(/flag/);
});

test("a row of the wrong width is refused", () => {
  expect(() => readClientLayout(["/dev/ttys001", "42"])).toThrow(/incomplete/);
});
