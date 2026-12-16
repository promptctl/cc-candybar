import { CreateMLCEngine } from "@mlc-ai/web-llm";
import { qwen } from "../activity";
import type { Report, InferenceRequest } from "../repair";
import { diagnosticMessage } from "../../src/utils/describe-value";

function emit(message: Report) {
  postMessage(message);
}

// [LAW:no-ambient-temporal-coupling] One worker owns one model, reused across
// turns. The host awaits each request and terminates the worker on interrupt.
let engine: Awaited<ReturnType<typeof CreateMLCEngine>> | undefined;

async function run(request: InferenceRequest | { type: "load" }) {
  engine ??= await CreateMLCEngine(
    qwen.id,
    {
      initProgressCallback: ({ text, progress }) => emit({ type: "loading", text, progress }),
    },
    { context_window_size: qwen.context },
  );
  if ("type" in request) return emit({ type: "ready" });
  const { system, user, max, grammar, document } = request;
  const stream = await engine.chat.completions.create({
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0,
    max_tokens: max,
    ...(grammar ? { response_format: { type: "grammar" as const, grammar } } : {}),
    stream: true,
    stream_options: { include_usage: true },
  });
  let content = "";
  let usage;
  let truncated = false;
  for await (const chunk of stream) {
    const partial = chunk.choices[0];
    // WebLLM sends token counts after the finish reason, including at the limit.
    if (partial?.finish_reason === "length") truncated = true;
    if (partial?.delta.content) {
      content += partial.delta.content;
      emit({ type: "chunk", text: document ? content : partial.delta.content });
    }
    if (chunk.usage) usage = chunk.usage;
  }
  if (!usage) throw new Error("Qwen returned an incomplete response.");
  emit({
    type: "done",
    content: content.trim(),
    truncated,
    input: usage.prompt_tokens,
    output: usage.completion_tokens,
  });
}

onmessage = (event: MessageEvent<InferenceRequest | { type: "load" }>) => {
  void run(event.data).catch((error) => emit({ type: "error", message: diagnosticMessage(error) }));
};
