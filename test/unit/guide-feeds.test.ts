import { project } from "../../site/activity";
import {
  choose,
  turn,
  type Completion,
  type Inference,
  type InferenceRequest,
  type Outcome,
} from "../../site/repair";
import type { Observation } from "../../site/activity";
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

const source = "<main><a href='/old'>Tickets</a></main>";
const answer = (content: string): Completion => ({
  type: "done",
  content,
  input: 150,
  output: 6,
});

function fixture(...tasks: ("EDIT" | "HEALTH" | "TEST")[]) {
  const events: Observation[] = [];
  const files: string[] = [];
  const previews: string[] = [];
  const output: string[] = [];
  const controller = new AbortController();
  const session = {
    id: "turn-2",
    brief: "Doors open in an hour.\nNobody can get tickets.",
    get source() {
      return files.at(-1) ?? source;
    },
    signal: controller.signal,
    status: () => "Server running",
    history: "You › Please look into ticket sales",
    inspect: (tool: string) => "Observed " + tool,
    savePage(html: string): Outcome {
      files.push(html);
      return { state: "returned", result: "Saved" };
    },
    preview(text: string) {
      previews.push(text);
    },
    output(line: string) {
      output.push(line);
    },
    record(event: Observation) {
      events.push(event);
    },
    now: () => 120,
  };
  // A decoder honours the grammar, so no choice outside it reaches the turn.
  // A broken one does, and only the harness's parser stands in its way.
  function run(message: string, infer: Inference, decoder: "grammar" | "broken" = "grammar") {
    let planning = true;
    return turn(message, session, async (input, stream) => {
      if (!planning) {
        const result = await infer(input, stream);
        if (decoder === "grammar" && input.grammar && !language(input.grammar).includes(result.content.trim()))
          throw new Error("The grammar refuses " + JSON.stringify(result.content));
        return result;
      }
      planning = false;
      return answer(
        [
          "Run unit tests? " + (tasks.includes("TEST") ? "yes" : "no"),
          "Probe /health? " + (tasks.includes("HEALTH") ? "yes" : "no"),
          "Modify index.html? " + (tasks.includes("EDIT") ? "yes" : "no"),
        ].join("\n"),
      );
    });
  }
  return { session, events, files, output, previews, controller, run };
}

test("questions use the tool Qwen selected, its result and the conversation, without writing a file", async () => {
  const { session, events, files, output, run } = fixture("HEALTH");
  const requests: InferenceRequest[] = [];
  const notes = await run("How is the service?", async (input) => {
    requests.push(input);
    return answer(requests.length === 1 ? "HEALTH" : input.grammar ? "CHAT" : "I changed the file.");
  });
  expect(requests[0]?.user).toContain(session.history);
  expect(requests[0]?.grammar).not.toMatch(/EDIT|CHAT/);
  expect(requests[1]?.user).toContain(session.history);
  expect(requests[1]?.user).toContain("Observed HEALTH");
  expect(notes).toContain("How is the service?");
  expect(output).toContain("Observed HEALTH");
  expect(files).toEqual([]);
  expect(events).toMatchObject([
    { kind: "prompt" },
    { kind: "response", calls: [] },
    {
      kind: "response",
      usage: { input_tokens: 150, output_tokens: 6 },
      calls: [{ id: "turn-2-1", name: "GET" }],
    },
    { kind: "result", ids: ["turn-2-1"] },
    { kind: "response", calls: [] },
    { kind: "response", calls: [], stop: "end_turn" },
  ]);
});

test("an interrupted HTML stream never publishes a partial page", async () => {
  const { run, events, files } = fixture("EDIT");
  await expect(
    run("Change the headline", async (request, stream) => {
      if (request.grammar) return answer("EDIT");
      stream?.("<main>unfinished");
      throw new Error("Interrupted");
    }),
  ).rejects.toThrow("Interrupted");
  expect(files).toEqual([]);
  expect(events.some((event) => event.kind === "result")).toBe(false);
});

test("a targeted edit previews and saves only the selected lines, then performs fresh checks", async () => {
  const { session, run, files, output, previews } = fixture("TEST", "HEALTH");
  files.push("<main>\n  <h1>First</h1>\n</main>\n");
  session.history = "Test\nPASS earlier\nGET /health\n200 earlier";
  const actions = ["EDIT 2-2", "TEST", "HEALTH", "CHAT"];
  await run("/edit Change the headline and check the site", async (request, stream) => {
    if (request.grammar) return answer(actions.shift()!);
    if (request.document) {
      stream?.("<h1>New");
      expect(files).toHaveLength(1);
      return answer("<h1>New</h1>");
    }
    return answer("Checked.");
  });
  expect(previews).toEqual(["<main>\n  <h1>New\n</main>\n"]);
  expect(files.at(-1)).toBe("<main>\n  <h1>New</h1>\n</main>\n");
  expect(output).toEqual(expect.arrayContaining(["Observed TEST", "Observed HEALTH"]));
});

test("a full page returned for a header edit leaves the original intact for a retry", async () => {
  const { run, files, events } = fixture("EDIT");
  const header = "<!doctype html>\n<title>Afterglow</title>";
  const original = header + '\n<link rel="stylesheet" href="poster.css">\n<body>One show</body>\n';
  files.push(original);
  const revised = original.replace("Afterglow", "Moonrise");
  const replies = ["EDIT 1-2", revised, "EDIT 1-2", header.replace("Afterglow", "Moonrise"), "Renamed.", "CHAT"];
  await run("Rename the show in the title", async ({ user }) => {
    if (replies.length === 4) {
      expect(files).toEqual([original]);
      expect(user).toContain("Return only the selected lines");
    }
    return answer(replies.shift()!);
  });
  expect(files).toEqual([original, revised]);
  expect(events.filter((event) => event.kind === "result")).toMatchObject([{ failed: true }, { failed: false }]);
});

test("a partial tool selection never becomes an edit", async () => {
  const { run, files, events } = fixture("EDIT");
  await expect(
    run("Edit the heading", async () => ({ ...answer("EDIT 1-1"), truncated: true })),
  ).rejects.toThrow("choosing an action");
  expect(files).toEqual([]);
  expect(events.flatMap((event) => (event.kind === "response" ? event.calls : []))).toEqual([]);
});

test("a delayed model completion cannot save or start another action after cancellation", async () => {
  const { run, controller, files, events } = fixture("EDIT");
  await expect(
    run("Try to fix it", async (request) => {
      if (request.grammar) return answer("EDIT");
      controller.abort(new Error("Stopped"));
      return answer("<main>This arrived too late</main>");
    }),
  ).rejects.toThrow("Stopped");
  expect(files).toEqual([]);
  expect(events.some((event) => event.kind === "result")).toBe(false);
});

test("each action sees its predecessor's result and the current file, even after a failed test", async () => {
  const { session, files, events, run } = fixture("TEST", "EDIT");
  const replies = [
    "LOGS",
    "EDIT 1-1",
    "<main>First</main>",
    "TEST",
    "First try failed.",
    "EDIT",
    "<main>Second</main>",
    "TEST",
    "Fixed.",
    "CHAT",
  ];
  session.inspect = (tool) =>
    tool === "LOGS" ? "Broken" : session.source.includes("Second") ? "PASS second try" : "FAIL first try";
  const notes = await run("Repair it", async (request) => {
    const next = replies.shift()!;
    if (next === "First try failed.") {
      expect(request.user).toContain("FAIL first try");
      expect(request.user).toContain("<main>First</main>");
    }
    if (next === "TEST") expect(request.grammar).not.toContain("CHAT");
    if (next === "Fixed.") {
      expect(request.user).toContain("- " + source);
      expect(request.user).toContain("+ <main>Second</main>");
      expect(request.user).toContain("PASS second try");
      expect(request.user).not.toContain("FAIL first try");
      expect(request.user).not.toContain("<main>First</main>");
    }
    return answer(next);
  });
  expect(notes).toContain("FAIL first try");
  expect(replies).toEqual([]);
  expect(files).toEqual(["<main>First</main>", "<main>Second</main>\n"]);
  const responses = events.filter((e) => e.kind === "response");
  const calls = responses.flatMap((e) => e.calls);
  expect(calls.map((c) => c.name)).toEqual(["Read", "Edit", "Test", "Edit", "Test"]);
  expect(new Set(calls.map((c) => c.id)).size).toBe(5);
  expect(events.flatMap((e) => (e.kind === "result" ? e.ids : []))).toEqual(calls.map((c) => c.id));
  expect(new Set(responses.map((e) => e.request)).size).toBe(responses.length);
  expect(new Set(responses.map((e) => e.message)).size).toBe(responses.length);
  expect(responses.filter((e) => e.stop === "end_turn")).toEqual([responses.at(-1)]);
});

test("passing checks still allow a second edit for an unmet part of the request", async () => {
  const { run, session, files, output } = fixture("EDIT", "TEST");
  files.push("<h1>Summer</h1>\n<a href='/old'>Buy</a>\n");
  session.inspect = () => "PASS link opens";
  await run("Fix the link and rename the show to Autumn", async ({ user, grammar, document }) => {
    if (document) {
      if (files.length === 1) return answer("<a href='/new'>Buy</a>");
      expect(user).toContain("The name is still Summer.");
      return answer(session.source.replace("Summer", "Autumn"));
    }
    if (!grammar) {
      expect(user).toContain("PASS link opens");
      expect(user).toContain("rename the show to Autumn");
      return answer(user.includes("<h1>Autumn</h1>") ? "Updated both." : "The name is still Summer.");
    }
    if (files.length === 1) return answer("EDIT 2-2");
    if (!grammar.includes('"CHAT"')) return answer("TEST");
    return answer(user.includes("The name is still Summer.") ? "EDIT" : "CHAT");
  });
  expect(files.at(-1)).toBe("<h1>Autumn</h1>\n<a href='/new'>Buy</a>\n");
  expect(output.filter((line) => line === "PASS link opens")).toHaveLength(2);
});

test("a stuck model leaves a visible limit and the failed attempts available for a follow-up", async () => {
  const { run, files, output, events } = fixture("EDIT");
  // Alternating failures never repeat the previous result, so only the limit ends the turn.
  let attempt = 0;
  const notes = await run("Fix it", async (request) => {
    if (request.grammar) return answer("EDIT 1-1");
    if (request.document) return ++attempt % 2 ? answer("") : { ...answer("<main>"), truncated: true };
    return answer("Could not edit.");
  });
  expect(output.filter((line) => line.includes("empty edit"))).toHaveLength(6);
  expect(output.filter((line) => line.includes("ran out of space"))).toHaveLength(6);
  expect(output).toContainEqual(expect.stringContaining("limit of 12 actions"));
  expect(notes).toContain("empty edit");
  expect(events.at(-1)).toMatchObject({ stop: "end_turn" });
  expect(files).toEqual([]);
});

test("a repeated failure ends the turn with an answer instead of spending the remaining steps", async () => {
  const { run, files, output, events } = fixture("EDIT");
  const notes = await run("Fix it", async (request) =>
    answer(request.grammar ? "EDIT 1-1" : request.document ? "" : "Could not edit."),
  );
  expect(output.filter((line) => line.includes("empty edit"))).toHaveLength(2);
  expect(output).toContainEqual(expect.stringContaining("repeated its last action"));
  expect(output).not.toContainEqual(expect.stringContaining("limit of"));
  expect(notes).toContain("Qwen › Could not edit.");
  expect(events.at(-1)).toMatchObject({ stop: "end_turn" });
  expect(files).toEqual([]);
});

test("an edit that changes the file is progress, even when its result reads like the last one", async () => {
  const { run, files, output } = fixture("EDIT");
  const doors = "<p>Doors at 8</p>";
  // Each save adds one more line the same, so each diff reads "+ <p>Doors at 8</p>".
  const documents = [source + "\n" + doors, [source, doors, doors].join("\n")];
  let choices = 0;
  await run("Add the door time", async (request) => {
    if (request.document) return answer(documents.shift()!);
    if (request.grammar) return answer(++choices === 1 ? "EDIT 1-1" : choices === 2 ? "EDIT" : "CHAT");
    return answer("Added the door time.");
  });
  expect(files).toHaveLength(2);
  expect(output.filter((line) => line.startsWith("+ " + doors))).toHaveLength(2);
  expect(output).not.toContainEqual(expect.stringContaining("repeated its last action"));
});

test.each(["EDIT 2-2", "EDIT 1-2", "EDIT 2-1"])(
  "a decoder that breaks its grammar with %s fails the turn instead of editing outside the file",
  async (choice) => {
    const { run, files } = fixture("EDIT");
    await expect(run("Fix it", async () => answer(choice), "broken")).rejects.toThrow(
      "Qwen chose lines " + choice.slice(5) + " of a 1-line file.",
    );
    expect(files).toEqual([]);
  },
);

test("a follow-up edit that keeps returning the saved file ends the turn once it repeats", async () => {
  const { run, session, files, output, events } = fixture("EDIT");
  session.savePage = (html: string): Outcome => {
    if (html === session.source) return { state: "returned", result: "Qwen returned the same file. No changes." };
    files.push(html);
    return { state: "returned", result: "Saved" };
  };
  let documents = 0;
  const notes = await run("/edit Point the link at /tickets", async (request) => {
    if (request.document) {
      documents++;
      return answer("<main><a href='/tickets'>Tickets</a></main>");
    }
    return answer(request.grammar ? "EDIT" : "The link opens /tickets.");
  });
  expect(files).toEqual(["<main><a href='/tickets'>Tickets</a></main>\n"]);
  expect(documents).toBe(3);
  expect(output.filter((line) => line.includes("same file"))).toHaveLength(2);
  expect(output).toContainEqual(expect.stringContaining("repeated its last action"));
  expect(output).not.toContainEqual(expect.stringContaining("limit of"));
  expect(notes).toContain("Qwen › The link opens /tickets.");
  expect(events.at(-1)).toMatchObject({ stop: "end_turn" });
});

// Every string a grammar of quoted literals, rule names and alternatives admits.
function language(grammar: string) {
  const rules = new Map(grammar.split("\n").map((line) => line.split(" ::= ") as [string, string]));
  const expand = (body: string): string[] =>
    body.split(" | ").flatMap((alternative) =>
      (alternative.match(/"[^"]*"|\S+/g) ?? []).reduce<string[]>(
        (prefixes, term) =>
          prefixes.flatMap((prefix) =>
            (term.startsWith('"') ? [JSON.parse(term) as string] : expand(rules.get(term)!)).map((s) => prefix + s),
          ),
        [""],
      ),
    );
  return expand(rules.get("root")!).sort();
}

test("Qwen can only choose an edit range inside the file, first line no later than the last", () => {
  expect(language(choose("", ["EDIT", "CHAT"], 3).grammar!)).toEqual(
    ["CHAT", "EDIT", "EDIT 1-1", "EDIT 1-2", "EDIT 1-3", "EDIT 2-2", "EDIT 2-3", "EDIT 3-3"].sort(),
  );
  expect(language(choose("", ["TEST", "CHAT"], 3).grammar!)).toEqual(["CHAT", "TEST"]);
});

test("only the final model document is saved, including open-ended changes outside the original incident", async () => {
  const { run, files, output } = fixture("EDIT");
  const original = [
    "<!doctype html>",
    "<title>Afterglow</title>",
    '<link rel="stylesheet" href="poster.css">',
    "<body>",
    "<h1>Afterglow</h1>",
    "</body>",
  ].join("\n");
  files.push(original);
  const newPage = original.replaceAll("Afterglow", "Moonrise");
  await run("Rename the show to Moonrise", async (request, stream) => {
    if (request.grammar) return answer(files.length === 1 ? "EDIT" : "CHAT");
    if (!request.document) return answer("Renamed the show.");
    stream?.("partial");
    expect(files).toEqual([original]);
    return answer("```html\n" + newPage + "\n```");
  });
  expect(files).toEqual([original, newPage + "\n"]);
  expect(output).toContain(
    [
      "- <title>Afterglow</title>",
      "+ <title>Moonrise</title>",
      "- <h1>Afterglow</h1>",
      "+ <h1>Moonrise</h1>",
      "Saved",
    ].join("\n"),
  );
});

test.each(["NOT_A_TOOL", "EDIT", "EDIT 1-1", "CHAT"])(
  "a read-only check rejects unavailable action %s",
  async (action) => {
    const { run, files } = fixture("TEST");
    await expect(run("Check it", async () => answer(action), "broken")).rejects.toThrow("unknown tool");
    expect(files).toEqual([]);
  },
);

test.each([
  [false, "Change the link inside <main>.", "Page rejected"],
  [true, "<!doctype html><main>unfinished", "out of space"],
] as const)(
  "rejected edits count inference and let Qwen act on the failure (%s)",
  async (truncated, content, failure) => {
    const { session, events, files, run } = fixture("EDIT");
    session.savePage = () => ({ state: "failed", error: "Page rejected" });
    const notes = await run("Update the link", async (request) => {
      if (request.document) return { ...answer(content), truncated, output: 640 };
      if (!request.grammar) return answer("Unable to edit.");
      if (!request.user.includes(failure)) return answer("EDIT");
      expect(request.user).toContain(source);
      return answer("CHAT");
    });
    expect(notes).toContain(failure);
    expect(files).toEqual([]);
    expect(events).toMatchObject([
      { kind: "prompt" },
      { kind: "response", calls: [] },
      { kind: "response", calls: [{ name: "Edit" }] },
      { kind: "response", usage: { output_tokens: 640 } },
      { kind: "result", failed: true },
      { kind: "response", calls: [] },
      { kind: "response", calls: [], stop: "end_turn" },
    ]);
  },
);

test("planning and follow-up classifier calls mark auxiliary while full-context calls carry workspace context", async () => {
  const { run, events, files } = fixture("EDIT");
  files.push("<h1>Summer</h1>\n");
  await run("Rename to Autumn", async ({ grammar, document }) => {
    if (document) return answer("<h1>Autumn</h1>\n");
    if (!grammar) return answer("Renamed.");
    return answer(files.length === 1 ? "EDIT" : "CHAT");
  });
  const responses = events.filter((event) => event.kind === "response");
  // Order: plan (aux), choose EDIT (full), edit (full), review (full), followUp CHAT (aux)
  expect(responses.map((event) => Boolean(event.auxiliary))).toEqual([true, false, false, false, true]);
});
