import { diagnosticMessage } from "../../src/utils/describe-value";
import type { QwenModel } from "../activity";
import type { Completion, Inference, InferenceRequest, Report } from "../repair";

// [LAW:effects-at-boundaries] Some browsers expose WebGPU without a usable
// adapter. The q4f16 variants need half precision. Checking downloads no weights.
export async function modelRequirement() {
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return "Requires WebGPU";
    return adapter.features.has("shader-f16") ? "" : "Requires WebGPU with shader-f16";
  } catch (error) {
    return "WebGPU unavailable · " + diagnosticMessage(error);
  }
}

// [LAW:effects-at-boundaries] WebLLM names each loading stage in its report
// text, and each stage reports its own progress from 0 to 1, so a label
// without its stage would show a finished download falling back to 0%. A
// phrase not listed here keeps the loader's own words.
const STAGES: readonly (readonly [phrase: string, stage: string])[] = [
  ["Start to fetch params", "Loading"],
  ["Fetching param cache", "Downloading"],
  ["Loading model from cache", "Loading"],
  ["Loading GPU shader modules", "Compiling shaders"],
  ["Finish loading", "Loading"],
];
const stageOf = (text: string) =>
  STAGES.find(([phrase]) => text.startsWith(phrase))?.[1] ?? text.split(/[[:]/)[0]!.trim();

// [LAW:no-ambient-temporal-coupling] A worker owns the model across requests.
// Terminating it also settles its one in-flight initialization or generation.
export type Progress = (
  text: string,
  reading?: { kind: "loading"; fraction: number } | { kind: "output" },
) => void;
export type WorkerRequest = { model: QwenModel["id"] } & (InferenceRequest | { type: "load" });

export class Engine {
  private worker?: Worker;
  private reject?: (err: Error) => void;
  ready = false;
  constructor(
    private progress: Progress,
    private readonly model: QwenModel,
  ) {}

  async load() {
    if (!this.ready) await this.request({ type: "load" });
  }

  infer: Inference = async (request, stream) => {
    const response = await this.request(request, stream);
    if (response.type !== "done") throw new Error("Qwen did not return a response.");
    if (request.grammar) this.progress("Thinking…");
    return response;
  };

  private request(request: InferenceRequest | { type: "load" }, stream?: (text: string) => void) {
    if (this.reject) throw new Error("Qwen is already working.");
    const agent = (this.worker ??= new Worker(
      new URL("./qwen.js" + new URL(import.meta.url).search, import.meta.url),
      { type: "module" },
    ));
    return new Promise<Completion | { type: "ready" }>((resolve, reject) => {
      this.reject = reject;
      agent.onerror = (e) => {
        if (agent === this.worker) this.stop(e.message || "Could not load Qwen.");
      };
      agent.onmessage = ({ data }: MessageEvent<Report>) => {
        if (agent !== this.worker) return;
        switch (data.type) {
          case "loading":
            this.progress(stageOf(data.text) + " " + Math.round(data.progress * 100) + "%", {
              kind: "loading",
              fraction: data.progress,
            });
            break;
          case "chunk":
            this.progress(
              "grammar" in request && request.grammar ? "Thinking…" : stream ? "Editing…" : "Writing…",
              { kind: "output" },
            );
            stream?.(data.text);
            break;
          case "error":
            this.stop(data.message);
            break;
          case "ready":
          case "done":
            this.ready = true;
            this.reject = undefined;
            resolve(data);
        }
      };
      // [LAW:no-ambient-temporal-coupling] After an interrupt the first
      // message to a fresh worker can be inference rather than a load.
      agent.postMessage({ ...request, model: this.model.id } satisfies WorkerRequest);
    });
  }

  stop(message = "Interrupted") {
    this.worker?.terminate();
    this.worker = undefined;
    this.ready = false;
    this.reject?.(new Error(message));
    this.reject = undefined;
  }
}
