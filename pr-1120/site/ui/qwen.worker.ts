import { CreateMLCEngine } from "@mlc-ai/web-llm";
import { qwen } from "../activity";
import { repair, type Report, type Task } from "../repair";
import { diagnosticMessage } from "../../src/utils/describe-value";

function emit(message: Report) {
  postMessage(message);
}

// [LAW:effects-at-boundaries] The worker owns the GPU engine for one run.
// Terminating it cancels download or inference without blocking the guide.
async function run(task: Task) {
  const engine = await CreateMLCEngine(
    qwen.id,
    {
      initProgressCallback: ({ text, progress }) => emit({ type: "loading", text, progress }),
    },
    { context_window_size: qwen.context },
  );
  await repair(
    task,
    async (content, grammar) => {
      const response = await engine.chat.completions.create({
        messages: [{ role: "user", content }],
        temperature: 0,
        max_tokens: 40,
        response_format: { type: "grammar", grammar },
      });
      const call = response.choices[0]?.message.content?.trim();
      if (!call || !response.usage) throw new Error("Qwen returned an incomplete tool call.");
      return { call, input: response.usage.prompt_tokens, output: response.usage.completion_tokens };
    },
    emit,
    Date.now,
  );
  emit({ type: "done" });
}

onmessage = (event: MessageEvent<Task>) => {
  void run(event.data).catch((error) => emit({ type: "error", message: diagnosticMessage(error) }));
};
