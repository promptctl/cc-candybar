import { CreateMLCEngine, prebuiltAppConfig } from "@mlc-ai/web-llm";
import { qwenContext } from "../activity";
import { stageOf } from "../load-stage";
import { watchDeviceLoss } from "./device-loss";
import { paceEnginePrefill } from "./prefill-pace";
import type { Report } from "../repair";
import type { WorkerRequest } from "./engine";
import { diagnosticMessage } from "../../src/utils/describe-value";

function emit(message: Report) {
  postMessage(message);
}

// [LAW:no-shared-mutable-globals] exception: WebLLM requests its own GPU
// device and exposes no device or device-lost hook, so the worker patches the
// adapter prototype every request goes through.
// [LAW:no-ambient-temporal-coupling] A module finishes evaluating before its
// worker handles a message, so every device WebLLM requests is watched.
// The host terminates a worker that reports an error and tells the visitor,
// mid-request or not. The next request starts a fresh worker.
watchDeviceLoss(GPUAdapter.prototype, (message) => emit({ type: "error", message }));

// [LAW:no-ambient-temporal-coupling] One worker owns one model, reused across
// turns. The host awaits each request and terminates the worker on interrupt.
let engine: Awaited<ReturnType<typeof CreateMLCEngine>> | undefined;

// [LAW:no-silent-failure] A loader phrase this page does not name still shows,
// in the loader's words, and the console says once that the list is behind.
const unnamed = new Set<string>();
function loading(text: string, progress: number) {
  const stage = stageOf(text);
  if (stage.kind === "unnamed" && !unnamed.has(stage.phrase)) {
    unnamed.add(stage.phrase);
    console.warn(`Qwen's loader reported a stage this page does not name: ${JSON.stringify(text)}`);
  }
  emit({ type: "loading", stage, progress });
}

async function run(request: WorkerRequest) {
  if (!engine) {
    const created = await CreateMLCEngine(
      request.model,
      {
        // [LAW:effects-at-boundaries] Chrome's Cache API can reject the
        // 318 MB first shard of 4B. WebLLM can store the same shards as files.
        appConfig: { ...prebuiltAppConfig, cacheBackend: "opfs", opfsAccessMode: "auto" },
        initProgressCallback: ({ text, progress }) => loading(text, progress),
      },
      { context_window_size: qwenContext },
    );
    paceEnginePrefill(created, request.model);
    engine = created;
  }
  if ("type" in request) return emit({ type: "ready" });
  const { system, user, max, grammar, document } = request;
  const stream = await engine.chat.completions.create({
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0,
    extra_body: { enable_thinking: false },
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
    const raw = partial?.delta.content;
    if (raw) {
      // [LAW:effects-at-boundaries] WebLLM includes its empty thinking
      // header in the first delta, even for grammar-constrained tool names.
      const delta = content ? raw : raw.replace(/^<think>\s*<\/think>\s*/, "");
      content += delta;
      if (delta) emit({ type: "chunk", text: document ? content : delta });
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

onmessage = (event: MessageEvent<WorkerRequest>) => {
  void run(event.data).catch((error) => emit({ type: "error", message: diagnosticMessage(error) }));
};
