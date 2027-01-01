import { project } from "../../site/activity";
import { NOT_A_RESPONSE, NO_USAGE } from "../../src/utils/transcript-types";

test("the selected transcript shares tool identity without prompt, command or todo contents", () => {
  expect(
    project([
      {
        timestampMs: 1,
        kind: "prompt",
        message: NOT_A_RESPONSE,
        activity: { command: "/personal" },
      },
      {
        timestampMs: 2,
        kind: "response",
        message: { usage: NO_USAGE, model: "claude" },
        activity: {
          started: [
            { name: "TodoWrite", id: "a" },
            { name: "Read", id: "b" },
          ],
          todos: [{ text: "private task", active: true, done: false }],
        },
      },
      {
        timestampMs: 3,
        kind: "tool-result",
        message: NOT_A_RESPONSE,
        activity: { finished: ["b"] },
      },
      {
        timestampMs: 4,
        kind: "response",
        isSidechain: true,
        message: { usage: NO_USAGE, model: "other" },
      },
      { timestampMs: 5, kind: "interrupt", message: NOT_A_RESPONSE },
    ]),
  ).toEqual([
    { at: 1, kind: "prompt" },
    {
      at: 2,
      kind: "response",
      model: "claude",
      calls: [
        { name: "TodoWrite", id: "a" },
        { name: "Read", id: "b" },
      ],
    },
    { at: 3, kind: "result", ids: ["b"] },
    { at: 5, kind: "interrupt" },
  ]);
});
