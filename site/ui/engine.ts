import type { Completion, Inference, Report } from "../repair";

// [LAW:effects-at-boundaries] Keep weights resident across prompts. A stop
// tears down the worker even during download and settles the outstanding turn.
export class Engine {
  private worker?: Worker;
  private reject?: (err: Error) => void;
  constructor(private progress: (text: string) => void) {}

  infer: Inference = (request, stream) => {
    if (!navigator.gpu)
      throw new Error(
        "WebGPU is unavailable. The monitor and /help commands still work. Use Chrome with WebGPU for Qwen.",
      );
    const agent = (this.worker ??= new Worker(new URL("./qwen.js", import.meta.url), { type: "module" }));
    return new Promise<Completion>((resolve, reject) => {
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
          case "done":
            this.reject = undefined;
            if (request.grammar) this.progress("Thinking…");
            resolve(data);
        }
      };
      agent.postMessage(request);
    });
  };

  stop(message = "Interrupted") {
    this.worker?.terminate();
    this.worker = undefined;
    this.reject?.(new Error(message));
    this.reject = undefined;
  }
}
