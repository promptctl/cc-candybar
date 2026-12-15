import { project } from "../../site/activity";
import { repair, type Report } from "../../site/repair";

test("the selected transcript shares tool identity without prompt, command or todo contents", () => {
  expect(
    project([
      { timestampMs: 1, kind: "prompt", message: {}, activity: { command: "/personal" } },
      {
        timestampMs: 2,
        kind: "response",
        message: { model: "claude" },
        activity: {
          started: [
            { name: "TodoWrite", id: "a" },
            { name: "Read", id: "b" },
          ],
          todos: [{ text: "private task", active: true, done: false }],
        },
      },
      { timestampMs: 3, kind: "tool-result", message: {}, activity: { finished: ["b"] } },
      { timestampMs: 4, kind: "response", isSidechain: true, message: { model: "other" } },
      { timestampMs: 5, kind: "interrupt", message: {} },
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

const source = '{variables:{probeState:{template:"{{- else if eq $d.release $d.release }}verified"}}}';
const answer = (call: string) => ({ call, input: 150, output: 6 });

test("an invalid model edit never reaches the file or the renderer", async () => {
  const events: Report[] = [];
  await expect(
    repair(
      { source, hint: "" },
      async () => answer("Edit eq $d.release $h.release }}extra"),
      (e) => events.push(e),
      () => 10,
    ),
  ).rejects.toThrow("Invalid edit");
  expect(events).toEqual([]);
});

test("hints and real tool results reach the next decision and a loop cannot claim success", async () => {
  const prompts: string[] = [];
  const events: Report[] = [];
  await expect(
    repair(
      { source, hint: "Read first" },
      async (prompt) => {
        prompts.push(prompt);
        return answer(prompts.length === 1 ? "Read" : "Edit ne $d.env $h.env");
      },
      (e) => events.push(e),
      () => 10,
    ),
  ).rejects.toThrow("seven tool calls");
  expect(prompts[0]).toContain("Read first");
  expect(prompts[1]).toContain("eq $d.release $d.release");
  expect(prompts[2]).toContain("Updated config.json5");
  expect(events.filter((e) => e.type === "call")).toHaveLength(7);
  expect(events.filter((e) => e.type === "result")).toHaveLength(7);
});
