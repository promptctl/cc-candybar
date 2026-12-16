import { project } from "../../site/activity";
import { turn, type Completion, type InferenceRequest } from "../../site/repair";
import type { Observation } from "../../site/activity";
import { NO_USAGE } from "../../src/utils/transcript-types";

test("the selected transcript shares tool identity without prompt, command or todo contents", () => {
  expect(
    project([
      {
        timestampMs: 1,
        kind: "prompt",
        message: { usage: NO_USAGE, model: null },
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
        message: { usage: NO_USAGE, model: null },
        activity: { finished: ["b"] },
      },
      {
        timestampMs: 4,
        kind: "response",
        isSidechain: true,
        message: { usage: NO_USAGE, model: "other" },
      },
      { timestampMs: 5, kind: "interrupt", message: { usage: NO_USAGE, model: null } },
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

const source = "<main><a href='/old'>Tickets</a></main>";
const answer = (content: string): Completion => ({
  type: "done",
  content,
  input: 150,
  output: 6,
});

function fixture() {
  const events: Observation[] = [];
  const files: string[] = [];
  const output: string[] = [];
  const session = {
    id: "turn-2",
    source,
    history: "You › Please look into ticket sales",
    inspect: (tool: string) => "Observed " + tool,
    savePage(html: string) {
      files.push(html);
      return "Saved";
    },
    preview() {},
    output(line: string) {
      output.push(line);
    },
    record(event: Observation) {
      events.push(event);
    },
    now: () => 120,
  };
  return { session, events, files, output };
}

test("questions use the tool Qwen selected, its result and the conversation, without writing a file", async () => {
  const { session, events, files, output } = fixture();
  const requests: InferenceRequest[] = [];
  const notes = await turn("How is the service?", session, async (input) => {
    requests.push(input);
    return answer(requests.length === 1 ? "HEALTH" : "I changed the file.");
  });
  expect(requests[0]?.user).toContain(session.history);
  expect(requests[1]?.user).toContain(session.history);
  expect(requests[1]?.user).toContain("Observed HEALTH");
  expect(notes).toContain("How is the service?");
  expect(output).toContain("Observed HEALTH");
  expect(files).toEqual([]);
  expect(events).toMatchObject([
    { kind: "prompt" },
    {
      kind: "response",
      usage: { input_tokens: 150, output_tokens: 6 },
      calls: [{ id: "turn-2", name: "GET" }],
    },
    { kind: "result", ids: ["turn-2"] },
    { kind: "response", calls: [] },
  ]);
});

test("an interrupted HTML stream never publishes a partial page", async () => {
  const { session, events, files } = fixture();
  await expect(
    turn("Change the headline", session, async (request, stream) => {
      if (request.grammar) return answer("EDIT");
      stream?.("<main>unfinished");
      throw new Error("Interrupted");
    }),
  ).rejects.toThrow("Interrupted");
  expect(files).toEqual([]);
  expect(events.some((event) => event.kind === "result")).toBe(false);
});

test("only the final model document is saved, including open-ended changes outside the original incident", async () => {
  const { session, files } = fixture();
  const newPage = '<!doctype html><link rel="stylesheet" href="poster.css"><body><h1>Moonrise</h1></body>';
  await turn("Rename the show to Moonrise", session, async (request, stream) => {
    if (request.grammar) return answer("EDIT");
    expect(request.user).toContain(source);
    stream?.("partial");
    expect(files).toEqual([]);
    return answer("```html\n" + newPage + "\n```");
  });
  expect(files).toEqual([newPage + "\n"]);
});

test("invalid output cannot escape the available tools", async () => {
  const { session, files } = fixture();
  await expect(turn("go", session, async () => answer("NOT_A_TOOL"))).rejects.toThrow("unknown tool");
  expect(files).toEqual([]);
});

test.each([
  [false, "Change the link inside <main>.", "Page rejected"],
  [true, "<!doctype html><main>unfinished", "out of space"],
] as const)(
  "rejected edits count inference but never report a completed write (%s)",
  async (truncated, content, failure) => {
    const { session, events, files } = fixture();
    session.savePage = () => { throw new Error("Page rejected"); };
    await expect(
      turn("Update the link", session, async (request) =>
        request.grammar ? answer("EDIT") : { ...answer(content), truncated, output: 640 },
      ),
    ).rejects.toThrow(failure);
    expect(files).toEqual([]);
    expect(events).toMatchObject([
      { kind: "prompt" },
      { kind: "response", calls: [{ name: "Edit" }] },
      { kind: "response", usage: { output_tokens: 640 } },
    ]);
  },
);
