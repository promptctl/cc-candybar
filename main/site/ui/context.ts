import type { MLCEngineInterface } from "@mlc-ai/web-llm";
import { qwenContext } from "../activity";
import type { Context, ContextManager, DefaultAgent } from "../agent";
import type { InferenceRequest } from "./qwen-model";

type Message = Context["messages"][number];

// The live context manager selects the conversation. Only the worker
// has the WebLLM tokenizer needed to fit it to the GPU context window.
export class ConversationContext implements ContextManager {
  mode: "fit" | "full" = "fit";

  select(agent: DefaultAgent): Context {
    const messages: Message[] = [];
    for (const { role, content } of agent.messages) {
      if (role === "system" || role === "exit") continue;
      const last = messages.at(-1);
      if (role === "observation" && last?.role === "observation") last.content += "\n" + content;
      else messages.push({ role, content });
    }
    return { system: agent.system, messages, mode: this.mode };
  }

  serialize() { return { mode: this.mode, window: qwenContext }; }
}

type Chat = { role: "system" | "assistant" | "user"; content: string };

// [LAW:one-source-of-truth] WebLLM stops before feeding the sampled end
// token to its cache. Put that boundary on the next role so a cached
// continuation and a full prefill produce the same ChatML.
const start = "<|im_start|>";
const roleEnd = "<|im_end|>\n";
export const chatTemplate = {
  system_template: start + "system\n{system_message}",
  roles: { user: roleEnd + start + "user", assistant: roleEnd + start + "assistant", tool: roleEnd + start + "tool" },
  role_content_sep: "\n",
  role_empty_sep: "\n",
  seps: [""],
  // WebLLM's role templates interpret $& and $$ inside code as replacements.
  role_templates: {},
};

// [LAW:one-source-of-truth] WebLLM's prompt_tokens can exclude the cached
// prefix. Count the formatted ChatML the model will see, including its header.
export async function fitContext(
  engine: Pick<MLCEngineInterface, "tokenize">,
  { system, messages, max, mode }: InferenceRequest,
) {
  const count = async (text: string) => (await engine.tokenize(text)).length;
  const size = (m: Chat) => count(start + m.role + "\n" + m.content + roleEnd);
  const instructions: Chat = { role: "system", content: system };
  const current = messages.findLastIndex((m) => m.role === "user");
  if (current < 0) throw new Error("Qwen needs a user message.");
  const request: Chat = { role: "user", content: messages[current]!.content };
  let context = await size(instructions) + await size(request) + await count(start + "assistant\n<think>\n\n</think>\n\n");
  // The system template always uses String.replace. Escape only for that
  // final substitution, after counting the literal system text.
  instructions.content = system.replaceAll("$", () => "$$");
  const budget = qwenContext - max;
  if (context > budget) throw new Error("This message leaves too little room for a reply. Shorten it and try again.");

  // The Qwen template accepts user and assistant roles. Distinguish
  // observations from the visitor's words even after switching models.
  const format = ({ role, content }: Message): Chat => role === "observation"
    ? { role: "user", content: "<tool_response>\n" + content + "\n</tool_response>" }
    : { role, content };

  if (mode === "full") {
    const full = messages.map(format);
    for (const [i, message] of full.entries()) if (i !== current) context += await size(message);
    if (context > budget) throw new Error("The full conversation exceeds the model window.");
    return { context, messages: [instructions, ...full] };
  }

  // [LAW:single-enforcer] Fit the current turn from newest action back.
  // Shorten a large observation here, keeping it intact on the live agent.
  const actions: Chat[] = [];
  for (let i = messages.length - 1; i > current; i -= 2) {
    const call = format(messages[i - 1]!);
    const result = messages[i]!;
    const tokens = await size(call);
    let content = result.content;
    let observation = format(result);
    let used = tokens + await size(observation);
    while (!actions.length && used + context > budget && content.length) {
      content = content.slice(0, Math.floor(content.length / 2));
      observation = format({ ...result, content: content + "\n[Shortened. Full output in agent.messages.findLast(m => m.role === 'observation').content]" });
      used = tokens + await size(observation);
    }
    if (used + context > budget) break;
    context += used;
    actions.unshift(call, observation);
  }
  if (messages.length > current + 1 && !actions.length)
    throw new Error("The latest action and request exceed Qwen’s context. Send a shorter follow-up.");

  const history: Chat[] = [];
  let end = current;
  for (let i = end - 1; i >= 0; i--) {
    if (messages[i]!.role !== "user") continue;
    const turn = messages.slice(i, end).map(format);
    let used = 0;
    for (const message of turn) {
      used += await size(message);
      if (used + context > budget) break;
    }
    // A large DOM inspection can outweigh the entire window. Preserve
    // the visitor’s question and the final reply for the next follow-up.
    if (used + context > budget) {
      const reply = turn.at(-1)!;
      if (turn.length > 2 && reply.role === "assistant") {
        const pair = await size(turn[0]!) + await size(reply);
        if (pair + context <= budget) {
          context += pair;
          history.unshift(turn[0]!, reply);
        }
      }
      break;
    }
    context += used;
    history.unshift(...turn);
    end = i;
  }
  return { context, messages: [instructions, ...history, request, ...actions] };
}
