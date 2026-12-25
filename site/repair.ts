import type { LoadStage } from "./load-stage";
import type { Observation } from "./activity";

// [LAW:single-enforcer] Both the chooser and the terminal dispatch this
// vocabulary. The model receives no project-specific diagnosis or solution.
export const tools = {
  SOURCE: { call: "Read index.html", purpose: "read the homepage source" },
  LOGS: {
    call: "Read startup.log",
    purpose: "view server startup warnings or errors",
  },
  ACCESS: { call: "Read access.log", purpose: "inspect recent requests" },
  HEALTH: { call: "GET /health", purpose: "check server health" },
  TEST: { call: "Test", purpose: "run unit tests" },
  ROUTES: { call: "Read routes", purpose: "list web server endpoints" },
  EDIT: { call: "Edit index.html", purpose: "change the page and see the new server state and test results" },
  CHAT: { call: "Reply", purpose: "end this turn with a message to the user" },
};

export type Action = keyof typeof tools;
const actions = Object.keys(tools) as Action[];
export type Inspection = Exclude<Action, "EDIT" | "CHAT">;
export interface InferenceRequest {
  system: string;
  user: string;
  max: number;
  grammar?: string;
  document?: boolean;
}
export type Report =
  | { type: "ready" }
  | { type: "loading"; stage: LoadStage; progress: number }
  | { type: "chunk"; text: string }
  | {
      type: "done";
      content: string;
      input: number;
      output: number;
      truncated?: boolean;
    }
  | { type: "error"; message: string };
export type Completion = Extract<Report, { type: "done" }>;
export type Inference = (input: InferenceRequest, stream?: (text: string) => void) => Promise<Completion>;

// [LAW:types-are-the-program] A rejected change is evidence for the next
// decision. An interrupted generation has no result at all.
export type Outcome = { state: "returned"; result: string } | { state: "failed"; error: string };
export type ToolStep = { id: string; action: Exclude<Action, "CHAT"> } & ({ state: "pending" } | Outcome);
export interface Session {
  readonly source: string;
  /** What the visitor's chosen project asks for. */
  brief: string;
  history: string;
  signal: AbortSignal;
  status: () => string;
  inspect: (tool: Inspection) => string;
  savePage: (html: string) => Outcome;
  output: (line: string, step: ToolStep | "CHAT" | "PLAN" | "HALT") => void;
  preview: (html: string) => void;
  record: (event: Observation) => void;
  now: () => number;
  id: string;
}

// [LAW:single-enforcer] The model picks the scope. The host can then
// distinguish a requested check from evidence left by a previous turn.
const objectives = [
  { action: "TEST", question: "Run unit tests?", label: "Run tests" },
  { action: "HEALTH", question: "Probe /health?", label: "Probe /health" },
  { action: "EDIT", question: "Modify index.html?", label: "Edit index.html" },
] as const;
async function planTurn(message: string, session: Session, infer: Inference) {
  const result = await infer({
    system:
      "Classify the user's request. Answer yes for each requested operation. Verification includes running tests. Modify the file only for an explicit request to fix or change the app. Questions and diagnostics are read only.",
    user: message,
    grammar:
      "root ::= " +
      objectives.map(({ question }) => JSON.stringify(question + " ") + ' ("yes" | "no")').join(' "\\n" '),
    max: 48,
  });
  session.signal.throwIfAborted();
  report(session, session.id, "plan", result);
  const answers = result.content.split("\n");
  const required = new Set<Action>();
  for (const [index, { action, question }] of objectives.entries()) {
    if (
      result.truncated ||
      answers.length !== objectives.length ||
      (answers[index] !== question + " yes" && answers[index] !== question + " no")
    )
      throw new Error("Qwen could not select a task.");
    if (answers[index] === question + " yes") required.add(action);
  }
  if (message.startsWith("/edit ")) required.add("EDIT");
  const labels = objectives.filter((o) => required.has(o.action)).map((o) => o.label);
  session.output(required.has("EDIT") ? labels.join(" · ") : ["Read only", ...labels].join(" · "), "PLAN");
  return required;
}

const selector = [
  "You are a coding agent. Pick one action per step. You see the result before picking another.",
  "Only index.html is writable. The server, its routes and the tests are fixed.",
  "When asked to fix something, investigate, use EDIT to make the change, and verify it. Each save runs the tests. If the fix failed, revise it.",
  "Use EDIT to make all changes together. If only one range needs changing, EDIT first-last replaces it. EDIT 3-3 replaces line 3.",
  "For a question or inspection, use read-only actions. If asked to run specific checks, run each one now, even if results appear in earlier conversation.",
  "Use CHAT only when finished or blocked.",
].join("\n");
// [LAW:types-are-the-program] Decoding admits only a range inside the
// file, first line no later than the last. Rule from<n> admits every line
// from n to the end, so the grammar grows with the file, not its square.
function editGrammar(lines: number) {
  const numbers = Array.from({ length: lines }, (_, i) => i + 1);
  return [
    'edit ::= "EDIT" | "EDIT " range',
    "range ::= " + numbers.map((n) => `"${n}-" from${n}`).join(" | "),
    ...numbers.map((n) => `from${n} ::= "${n}"` + (n < lines ? ` | from${n + 1}` : "")),
  ];
}

// [LAW:single-enforcer] The menu and decoding grammar describe the same
// actions. An inspection stays in evidence until the file changes.
export function choose(user: string, available: Action[], lines: number): InferenceRequest {
  const choices = available.map((key) =>
    key === "EDIT" ? { root: "edit", rules: editGrammar(lines) } : { root: JSON.stringify(key), rules: [] },
  );
  return {
    system: selector,
    user:
      "Available actions:\n" +
      available.map((key) => key + " = " + tools[key].purpose).join("\n") +
      "\n" +
      user +
      "\nSelect the next action.",
    max: 24,
    grammar: ["root ::= " + choices.map(({ root }) => root).join(" | "), ...choices.flatMap(({ rules }) => rules)].join(
      "\n",
    ),
  };
}

// [LAW:no-ambient-temporal-coupling] Let the agent assess the saved page
// before deciding to stop. Its report may identify work the tests miss.
function followUp(progress: string): InferenceRequest {
  return {
    system:
      "Classify the progress report. Choose EDIT if the report identifies a requested change still missing or broken. Choose CHAT if the work is complete or blocked.",
    user: progress,
    max: 8,
    grammar: 'root ::= "EDIT" | "CHAT"',
  };
}
const edit =
  "Apply the user's request to index.html using the evidence. Preserve unrelated markup and styles. Keep the link to poster.css. Return raw static HTML or CSS without line numbers, fences or commentary.";
const answer = [
  "Reply to the current request in plain text. Keep it to one or two sentences.",
  "Report only what the tools did this turn. Only index.html is writable. You cannot change server routes, tests or configuration.",
  "A failure from before a passing retest is historical. Mention outstanding failures only if the latest evidence shows them.",
  "If no edit was saved, do not claim a change. Do not speculate about failures after checks pass.",
].join("\n");

interface Range {
  first: number;
  last: number;
}
type Decision = { action: "EDIT"; range?: Range } | { action: Exclude<Action, "EDIT"> };

// [LAW:parse-dont-validate] A truncated range could still look like a
// valid command. Never act on a prefix of the model's decision. The grammar
// keeps a range inside the file, so one outside it is the decoder's defect.
function decision(result: Completion, available: Action[], lines: number): Decision | Error {
  const text = result.content.trim();
  if (result.truncated) return new Error("Qwen ran out of space choosing an action.");
  const span = /^EDIT ([1-9]\d*)-([1-9]\d*)$/.exec(text);
  const action = available.find((name) => name === (span ? "EDIT" : text));
  if (!action) return new Error("Qwen returned an unknown tool.");
  if (!span) return { action };
  const range = { first: Number(span[1]), last: Number(span[2]) };
  if (range.first > range.last || range.last > lines)
    return new Error("Qwen chose lines " + text.slice(5) + " of a " + lines + "-line file.");
  return { action: "EDIT", range };
}

function documentText(text: string) {
  return text
    .replace(/^\s*`{3}(?:html|css)?\s*/i, "")
    .replace(/\s*`{3}\s*$/, "")
    .trim();
}

function sourceLines(html: string) {
  return html.replace(/\n$/, "").split("\n");
}

// [LAW:one-source-of-truth] Both edit modes report what the workspace
// actually saved. Leave unchanged lines around the edit out of the terminal.
function savedDiff(before: string, after: string) {
  const old = sourceLines(before);
  const current = sourceLines(after);
  if (old.length === current.length) {
    return current.flatMap((line, i) => (line === old[i] ? [] : ["- " + old[i], "+ " + line])).join("\n");
  }
  const shared = Math.min(old.length, current.length);
  let start = 0;
  let end = 0;
  while (start < shared && old[start] === current[start]) start++;
  while (end < shared - start && old.at(-end - 1) === current.at(-end - 1)) end++;
  return [
    ...old.slice(start, old.length - end).map((line) => "- " + line),
    ...current.slice(start, current.length - end).map((line) => "+ " + line),
  ].join("\n");
}

const stepLimit = 12;
// [LAW:no-silent-failure] When the harness, not Qwen, ends a turn, the
// transcript says why. Neither ending is a user interruption.
const halts = {
  limit: "Reached the limit of " + stepLimit + " actions. Send a follow-up to continue.",
  stalled: "Qwen repeated its last action and got the same result. Send a follow-up to continue.",
};

// [LAW:types-are-the-program] What a response does to the turn, as Claude
// Code's transcript says it: a call leaves the turn open for the tool's
// result, an answer ends it, and a step between them does neither.
export type Effect = { kind: "call"; id: string; name: string } | { kind: "answer" } | { kind: "step" };
const stops = { call: "tool_use", answer: "end_turn", step: undefined } as const;

// [LAW:nothing-unseen] Every completed inference costs tokens and is
// recorded once, under its key, with what it does to the turn.
export function recordResponse(session: Pick<Session, "record" | "now">, key: string, result: Completion, effect: Effect) {
  session.record({
    at: session.now(),
    kind: "response",
    message: "msg-" + key,
    request: "req-" + key,
    usage: {
      input_tokens: result.input,
      output_tokens: result.output,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    calls: effect.kind === "call" ? [{ id: effect.id, name: effect.name }] : [],
    stop: stops[effect.kind],
  });
}

// A turn whose last step is a tool's result ends with a response that costs
// nothing and states no usage: a transcript ends a turn only with a final
// response, and this one asked Qwen for no more.
export function endTurn(session: Pick<Session, "record" | "now">, key: string) {
  session.record({ at: session.now(), kind: "response", message: "msg-" + key, request: "req-" + key, calls: [], stop: "end_turn" });
}

// Separate inference requests share the action's ID. Only the final answer
// ends the turn.
function report(
  session: Session,
  id: string,
  part: "plan" | "select" | "edit" | "review" | "answer",
  result: Completion,
  tool?: string,
) {
  recordResponse(
    session,
    id + "-" + part,
    result,
    tool ? { kind: "call", id, name: tool.split(" ")[0]! } : { kind: part === "answer" ? "answer" : "step" },
  );
}

// [LAW:one-source-of-truth] Drafts and the saved change splice into the
// same revision. Untouched lines never pass through the model's output.
async function change(
  session: Session,
  infer: Inference,
  id: string,
  user: string,
  range?: Range,
): Promise<Outcome> {
  const source = session.source;
  const lines = sourceLines(source);
  const selected = range ? lines.slice(range.first - 1, range.last).join("\n") : "";
  const instruction = range
    ? "Return only the replacement for lines " + range.first + "-" + range.last + ":\n" + selected
    : "Return the entire document from <!doctype html> through the closing body or html tag.";
  function apply(replacement: string) {
    if (!range) return replacement + "\n";
    const indent = selected.match(/^[ \t]+/)?.[0] ?? "";
    const page = [...lines.slice(0, range.first - 1), indent + replacement, ...lines.slice(range.last)];
    return page.join("\n") + (source.endsWith("\n") ? "\n" : "");
  }
  const result = await infer(
    { system: edit, user: user + "\n" + instruction, max: 2048, document: true },
    (text) => session.preview(apply(documentText(text))),
  );
  session.signal.throwIfAborted();
  report(session, id, "edit", result);
  if (result.truncated) return { state: "failed", error: "Qwen ran out of space. Try a smaller edit." };
  const replacement = documentText(result.content);
  if (!replacement) return { state: "failed", error: "Qwen returned an empty edit." };
  // [LAW:parse-dont-validate] HTML parsers can silently join two bodies.
  // A header edit may include the doctype, but must leave the rest of
  // the file outside the replacement.
  if (
    range &&
    /^<!doctype\b/i.test(replacement) &&
    (range.first > 1 || (range.last < lines.length && /<\/(?:body|html)\s*>/i.test(replacement)))
  )
    return {
      state: "failed",
      error: "Return only the selected lines or use EDIT without a range for an entire document.",
    };
  return session.savePage(apply(replacement));
}

// [LAW:effects-at-boundaries] Each action runs against the live workspace.
// Its observation, including a failed check or rejected edit, informs the
// next decision. The brief supplies no prescribed sequence or solution.
export async function turn(message: string, session: Session, infer: Inference) {
  const { record, now, signal } = session;
  const original = session.source;
  const journal: string[] = [];
  let lastSave: { checks: string; next: number } | undefined;
  const observed = new Set<Action>();
  record({ at: now(), kind: "prompt" });
  signal.throwIfAborted();
  const direct = message.startsWith("/edit ");
  const request = "User request: " + message.replace(/^\/edit /, "");
  const required = await planTurn(message, session, infer);
  let finalReply: string | undefined;
  let ending: "answered" | keyof typeof halts = "limit";
  let previous: { action: Action; text: string } | undefined;

  async function describe(id: string, part: "review" | "answer") {
    const result = await infer({ system: answer, user: revision(), max: 512 });
    signal.throwIfAborted();
    report(session, id, part, result);
    if (!result.content) throw new Error("Qwen returned an empty response.");
    return result.content + (result.truncated ? " [reply truncated]" : "");
  }

  function currentFile() {
    return (
      "Current index.html\n" +
      sourceLines(session.source)
        .map((line, i) => i + 1 + "| " + line)
        .join("\n")
    );
  }

  function context() {
    return [
      "Project brief: " + session.brief,
      session.history && "Previous conversation (before this request):\n" + session.history,
      "Actions performed for this request:\n" + (journal.join("\n").slice(-6000) || "None yet."),
      currentFile(),
      session.source === original ? "No changes to index.html this turn." : "Updated index.html is saved.",
      journal.length ? session.status() : "",
      request,
    ]
      .filter(Boolean)
      .join("\n");
  }

  // Once a revision has been checked, review the actual file against
  // the request. Earlier failures and the project's brief can contradict
  // the current page. They remain in the terminal and conversation.
  function revision() {
    if (!lastSave) return context();
    return [
      request,
      "Net changes saved to index.html:\n" + (savedDiff(original, session.source) || "None."),
      "Results on this revision:\n" +
        [lastSave.checks, ...journal.slice(lastSave.next)].join("\n").slice(-6000),
      session.status(),
      currentFile(),
    ].join("\n");
  }

  for (let step = 1; step <= stepLimit; step++) {
    signal.throwIfAborted();
    const id = session.id + "-" + step;
    const pending = [...required].filter((action) => !observed.has(action));
    const progress = lastSave && !pending.length ? await describe(id, "review") : undefined;
    const available = actions.filter((action) => {
      if (progress) return action === "EDIT" || action === "CHAT";
      if (step === 1 && direct) return action === "EDIT";
      if (action === "EDIT") return required.has(action);
      if (action === "CHAT") return !pending.length;
      return !observed.has(action);
    });
    const user = progress
      ? revision() +
        "\nYour progress report: " +
        progress +
        "\nComplete the remaining changes. Keep the working parts."
      : context() + (pending.length ? "\nStill required: " + pending.join(", ") : "");
    const lines = sourceLines(session.source).length;
    const choice = await infer(progress ? followUp(progress) : choose(user, available, lines));
    signal.throwIfAborted();
    const next = decision(choice, available, lines);
    if (next instanceof Error) {
      report(session, id, "select", choice);
      throw next;
    }
    const { action } = next;
    if (action === "CHAT") {
      report(session, id, progress ? "answer" : "select", choice);
      finalReply = progress;
      ending = "answered";
      break;
    }
    if (progress) session.output(progress, "CHAT");
    report(session, id, "select", choice, tools[action].call);
    const range = next.action === "EDIT" ? next.range : undefined;
    const tool = tools[action].call + (range ? " · lines " + range.first + "-" + range.last : "");
    session.output(tool, { id, state: "pending", action });
    const before = session.source;
    let outcome: Outcome =
      action === "EDIT"
        ? await change(session, infer, id, user, range)
        : { state: "returned", result: session.inspect(action) };
    if (outcome.state === "returned" && before !== session.source) {
      lastSave = { checks: outcome.result, next: journal.length + 1 };
      const diff = savedDiff(before, session.source);
      if (diff) outcome = { state: "returned", result: diff + "\n" + outcome.result };
      // A previous check says nothing about this revision. Only the
      // route table is independent of the saved page.
      for (const name of observed) if (name !== "ROUTES") observed.delete(name);
    }
    observed.add(action);
    const text = outcome.state === "failed" ? "ERROR " + outcome.error : outcome.result;
    record({ at: now(), kind: "result", ids: [id], failed: outcome.state === "failed" });
    session.output(text, { id, action, ...outcome });
    journal.push(tool + "\n" + text);
    // A step that left the file as it was and got the previous action's
    // result again, whatever range it tried, taught Qwen nothing. A model
    // that learns nothing from a result spends every remaining step the same way.
    const unchanged = before === session.source;
    if (unchanged && previous?.action === action && previous.text === text) {
      ending = "stalled";
      break;
    }
    previous = { action, text };
  }
  // A turn the harness ended still reports what happened and retains the
  // evidence for a follow-up.
  if (ending !== "answered") {
    session.output(halts[ending], "HALT");
    journal.push(halts[ending]);
  }
  signal.throwIfAborted();
  const reply = finalReply ?? (await describe(session.id, "answer"));
  session.output(reply, "CHAT");
  return ["You › " + message, ...journal, "Qwen › " + reply].join("\n");
}
