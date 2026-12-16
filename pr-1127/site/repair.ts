import { qwen, type Observation } from "./activity";
import { isCompletePage } from "../examples/plugins/service/html.mjs";

export const incident = "Doors open in an hour.\nNobody can get tickets.";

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
  EDIT: { call: "Edit index.html", purpose: "modify the page" },
  CHAT: { call: "Reply", purpose: "answer or explain" },
};

export type Action = keyof typeof tools;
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
  | { type: "loading"; text: string; progress: number }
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

// [LAW:types-are-the-program] Only a tool that returned has evidence.
export type ToolStep = { action: Exclude<Action, "CHAT"> } & (
  | { state: "pending" }
  | { state: "returned"; result: string }
);
interface Session {
  source: string;
  history: string;
  inspect: (tool: Inspection) => string;
  write: (html: string) => string;
  output: (line: string, step: ToolStep | "CHAT") => void;
  preview: (html: string) => void;
  record: (event: Observation) => void;
  now: () => number;
  id: string;
}

const selector = [
  "Select the best tool to fulfill the user's current request. Reply with one word.",
  ...Object.entries(tools).map(([key, tool]) => key + " = " + tool.purpose),
].join("\n");
const grammar =
  "root ::= " +
  Object.keys(tools)
    .map((k) => JSON.stringify(k))
    .join(" | ");
const edit = `Edit the open index.html according to the user's request. Return only the complete HTML document starting with <!doctype html>. Preserve existing markup and styles except for the requested change. The site supports static HTML and CSS. Keep the link to poster.css.`;
const answer = `You're Qwen, a coding agent in the Afterglow project. Answer the user's request in one or two sentences using the open file and terminal evidence. Say when you need more evidence. You are reporting observations. Only an Edit tool can change the page.`;

function isAction(name: string): name is Action {
  return Object.hasOwn(tools, name);
}

function documentText(text: string) {
  return text
    .replace(/^\s*`{3}(?:html)?\s*/i, "")
    .replace(/\s*`{3}\s*$/, "")
    .trim();
}

// [LAW:effects-at-boundaries] The transcript describes executed tools. An
// answer cannot report tests to Candybar or publish a change to the server.
export async function turn(message: string, session: Session, infer: Inference) {
  const { id, record, now } = session;
  record({ at: now(), kind: "prompt" });
  const choice = await infer({
    system: selector,
    user: [session.history, "Current request: " + message].filter(Boolean).join("\n"),
    max: 12,
    grammar: message.startsWith("/edit ") ? 'root ::= "EDIT"' : grammar,
  });
  const action = choice.content.trim();
  function usage(result: Completion, part: string, name?: string) {
    const key = id + "-" + part;
    record({
      at: now(),
      kind: "response",
      model: qwen.name,
      message: "msg-" + key,
      request: "req-" + key,
      usage: {
        input_tokens: result.input,
        output_tokens: result.output,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      calls: name ? [{ id, name }] : [],
      stop: name ? "tool_use" : "end_turn",
    });
  }
  if (!isAction(action)) {
    usage(choice, "select");
    throw new Error("Qwen returned an unknown tool.");
  }
  const tool = tools[action].call;
  const isTool = action !== "CHAT";
  usage(choice, "select", isTool ? tool.split(" ")[0] : undefined);
  const journal = ["You › " + message];
  function returned(action: Exclude<Action, "CHAT">, text: string) {
    record({ at: now(), kind: "result", ids: [id] });
    session.output(text, { state: "returned", action, result: text });
    journal.push(tool + "\n" + text);
  }
  const changing = action === "EDIT";
  if (isTool) {
    session.output(tool, { state: "pending", action });
    if (!changing) returned(action, session.inspect(action));
  }
  const user = [
    "Support ticket: " + incident,
    session.history,
    "Open file index.html\n" + session.source,
    ...journal.slice(1),
    "User: " + message.replace(/^\/edit /, ""),
  ]
    .filter(Boolean)
    .join("\n");
  const result = await infer(
    {
      system: changing ? edit : answer,
      user,
      max: changing ? 640 : 120,
      document: changing,
    },
    changing ? (text) => session.preview(documentText(text)) : undefined,
  );
  // [LAW:nothing-unseen] Inference used tokens even if its proposed edit
  // cannot be saved. Only a returned tool earns a completion in the transcript.
  usage(result, "finish");
  if (changing) {
    if (result.truncated) throw new Error("Qwen ran out of space. The incomplete edit was discarded.");
    const next = documentText(result.content);
    if (!isCompletePage(next))
      throw new Error("Qwen did not return a complete HTML page with poster.css. The file is unchanged.");
    returned(action, session.write(next + "\n"));
  } else {
    if (!result.content) throw new Error("Qwen returned an empty response.");
    session.output(result.content, "CHAT");
    journal.push("Qwen › " + result.content);
  }
  return journal.join("\n");
}
