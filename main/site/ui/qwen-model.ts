import { exit, FormatError, InterruptAgentFlow, type Assistant, type Context, type Message, type Model, type Output } from "../agent";
import type { LoadStage } from "../load-stage";

export interface InferenceRequest extends Context {
  max: number;
  temperature: number;
}
export type Report =
  | { type: "ready" }
  | { type: "loading"; stage: LoadStage; progress: number }
  | { type: "chunk"; text: string }
  | { type: "done"; content: string; input: number; output: number; truncated?: boolean }
  | { type: "error"; message: string };
export type Completion = Extract<Report, { type: "done" }>;
export type Inference = (request: InferenceRequest) => Promise<Completion>;

export const systemTemplate = `You are Qwen. Talk directly to the user. You can work anywhere in this browser tab, including changing your own running harness.

When the user wants something done, act on the page. Send JavaScript on its own lines like this:
<run>
const heading = tools.preview.querySelector("h1")
return heading?.outerHTML
</run>
Each block runs in order as an async function in the top page. Use await, console.log and return. Wait for <tool_response> with the actual output or error before reporting results. Continue acting as needed. Reply in ordinary text to finish or ask a question. Use Markdown fences for code examples.

window and document are the whole live page. Use any browser API available here. tools.preview and tools.bar are the live project and Candybar documents. tools.ui exposes the page controls and their setters. tools.terminal is xterm. tools.config is the statusline source, tools.apply(source) updates it.
Use tools.files to read source and tools.save({"index.html": html, "app.js": js, "poster.css": css}) to update files together, run checks and refresh. After saving or navigating, await tools.ready() for the new preview document. Direct DOM edits last for the life of that document. tools.service is the running app. tools.navigate(path), tools.check(), tools.logs(), tools.routes(), tools.health(), tools.access(), tools.undo().
The preview embeds files linked directly from HTML. Keep scripts and styles self-contained or use absolute URLs for their dependencies.
Use tools.download(name, data, mime) to give the user a file. For APIs needing a real user gesture, await tools.onClick("Choose file", () => window.showOpenFilePicker()).
You can inspect, add or replace functions on tools and agent. agent.system, agent.messages, agent.config, agent.model, agent.context, agent.env, agent.run, agent.step, agent.query and agent.executeActions are live. Keep values in agent.state across calls. signal is aborted on Stop. Page code can use window.qwen.agent or await window.qwen.send(message).
Available tools and properties: {{tools}}.`;

// [LAW:parse-dont-validate] A code example is dialogue. Parse a whole
// response before executing any of it, including multi-action responses.
function parse(text: string) {
  const actions: string[] = [];
  const prose: string[] = [];
  let block: string[] | undefined;
  let fence: string | undefined;
  for (let line of text.split(/\r?\n/)) {
    if (!block) {
      const marker = line.trimStart().match(/^(`{3,}|~{3,})/)?.[0];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence) && marker === line.trim()) fence = undefined;
        prose.push(line);
        continue;
      }
      if (fence || !line.trimStart().startsWith("<run>")) {
        prose.push(line);
        continue;
      }
      block = [];
      line = line.trimStart().slice("<run>".length);
    }
    if (line.trimEnd().endsWith("</run>")) {
      block.push(line.trimEnd().slice(0, -"</run>".length));
      actions.push(block.join("\n").trim());
      block = undefined;
    } else block.push(line);
  }
  if (block || actions.some((code) => !code))
    return { error: "Send a complete <run>JavaScript</run> block." };
  if (!text.trim()) return { error: "Empty response. Reply to the user or send a <run> block." };
  return { actions, prose: prose.join("\n").trim() };
}

// The model owns its wire format. A conversational reply is a submission
// in this environment, so every turn still finishes with an explicit exit.
export class QwenModelAdapter implements Model {
  config = { max: 4096, temperature: 0 };
  parse = parse;

  constructor(public infer: Inference, public name: () => string) {}

  formatMessage(role: "system" | "user", content: string): Message {
    return { role, content };
  }

  async query(context: Context): Promise<Assistant> {
    const { content, input, output, truncated } = await this.infer({ ...context, ...this.config });
    const id = crypto.randomUUID();
    const reply = this.parse(content.replace(/^<think>\s*<\/think>\s*/, ""));
    const actions = (truncated ? [] : reply.actions ?? []).map((code, i) => ({ id: id + "-" + i, code }));
    const message: Assistant = {
      role: "assistant", content,
      extra: { id, input, output, truncated, cost: 0, actions, prose: truncated ? content : reply.prose ?? "" },
    };
    if (truncated)
      throw new InterruptAgentFlow([message, exit("TokenLimit", "", "Qwen reached the token limit. No code from this reply ran.")]);
    if (reply.error !== undefined)
      throw new FormatError([message, { role: "observation", content: reply.error, formatError: true }]);
    return message;
  }

  formatObservationMessages(message: Assistant, outputs: Output[]): Message[] {
    if (!outputs.length) return [exit("Submitted", message.extra.prose)];
    const results = outputs.map((output, i) => ({ id: message.extra.actions[i]!.id, ...output }));
    return [{ role: "observation", content: outputs.map(result => result.text).join("\n"), extra: { results } }];
  }

  getTemplateVars() { return { model: this.name(), ...this.config }; }
  serialize() { return this.getTemplateVars(); }
}
