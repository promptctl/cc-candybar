import type { Completion, Inference, InferenceRequest, Report } from "../repair";

// [LAW:no-ambient-temporal-coupling] A worker owns the model across requests.
// Terminating it also settles its one in-flight initialization or generation.
export class Engine {
  private worker?: Worker;
  private reject?: (err: Error) => void;
  ready = false;
  constructor(private progress: (text: string) => void) {}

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
    if (!navigator.gpu) throw new Error("WebGPU is unavailable. You can still use Candybar and the site.");
    if (this.reject) throw new Error("Qwen is already working.");
    const agent = (this.worker ??= new Worker(new URL("./qwen.js", import.meta.url), { type: "module" }));
    return new Promise<Completion | { type: "ready" }>((resolve, reject) => {
      this.reject = reject;
      agent.onerror = (e) => {
        if (agent === this.worker) this.stop(e.message || "Could not load Qwen.");
      };
      agent.onmessage = ({ data }: MessageEvent<Report>) => {
        if (agent !== this.worker) return;
        switch (data.type) {
          case "loading":
            this.progress("Loading " + Math.round(data.progress * 100) + "%");
            break;
          case "chunk":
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
      agent.postMessage(request);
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
