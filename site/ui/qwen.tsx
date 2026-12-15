import { useLayoutEffect, useRef, useState } from "react";
import { diagnosticMessage } from "../../src/utils/describe-value";
import { condition, probes, type Report, type Task } from "../repair";
import type { Guide } from "../guide-api";

interface Props {
  guide: Guide;
  original: string;
  source: string;
  verified: (source: string) => void;
  checked: boolean;
  draft: boolean;
  busy: (active: boolean) => void;
  apply: (file: string, restart: boolean) => boolean;
  sample: string;
  show: (sample: string) => void;
}

type Line = { call: string; tokens: number; result?: string };

export function Qwen({
  guide,
  original,
  draft,
  verified,
  checked,
  busy,
  apply,
  sample,
  show,
  source,
}: Props) {
  const worker = useRef<Worker | null>(null);
  const [lines, log] = useState<Line[]>([]);
  const [run, setRun] = useState<"idle" | "running" | "passed" | "stopped">("idle");
  const [progress, setProgress] = useState<{ text: string; value: number }>();
  const [error, fail] = useState("");
  const patch = condition(source);
  const [hint, setHint] = useState("");
  const running = run === "running";

  useLayoutEffect(
    () => () => {
      worker.current?.terminate();
      worker.current = null;
      busy(false);
    },
    [busy],
  );

  function stop(next: typeof run, reason = "") {
    worker.current?.terminate();
    worker.current = null;
    setRun(next);
    busy(false);
    setProgress(undefined);
    fail(reason);
  }

  function begin(start: boolean) {
    stop("idle");
    log([]);
    if (!apply(original, true) || !start) return;
    try {
      if (!navigator.gpu)
        throw new Error(
          "WebGPU is unavailable. Use a WebGPU browser on HTTPS or localhost, or explore the release recipe.",
        );
      const agent = new Worker(new URL("./qwen.js", import.meta.url), { type: "module" });
      worker.current = agent;
      setRun("running");
      busy(true);
      setProgress({ text: "Preparing WebGPU…", value: 0 });
      guide.record([{ at: Date.now(), kind: "prompt" }]);
      let applied = original;
      // [LAW:no-ambient-temporal-coupling] A queued worker message from an
      // abandoned run cannot publish to the next session or its download.
      agent.onerror = (e) => {
        if (agent === worker.current) stop("stopped", e.message || "Could not start the Qwen worker.");
      };
      agent.onmessage = ({ data }: MessageEvent<Report>) => {
        if (agent !== worker.current) return;
        switch (data.type) {
          case "loading":
            setProgress({ text: data.text, value: data.progress });
            break;
          case "call":
            setProgress(undefined);
            guide.record([data.event]);
            log((history) => [...history, { call: data.call, tokens: data.tokens }]);
            break;
          case "result":
            guide.record([data.event]);
            log((history) =>
              history.map((line, i) => (i + 1 === history.length ? { ...line, result: data.summary } : line)),
            );
            if (applied !== data.source) {
              if (!apply(data.source, false)) return stop("stopped", "Candybar could not load the edit.");
              applied = data.source;
            }
            break;
          case "error":
            stop("stopped", data.message);
            break;
          case "done":
            verified(applied);
            stop("passed");
            break;
        }
      };
      agent.postMessage({ source: original, hint: hint.trim() } satisfies Task);
    } catch (e) {
      stop("stopped", diagnosticMessage(e));
    }
  }

  return (
    <div className="agent">
      <div className="agent-heading">
        <strong>Catch a stale release</strong>
        <div className="agent-buttons">
          {run !== "idle" && !running && (
            <button disabled={draft} onClick={() => begin(false)}>
              Reset task
            </button>
          )}
          {running ? (
            <button onClick={() => stop("stopped")}>Stop Qwen</button>
          ) : (
            <button className="agent-action" disabled={draft} onClick={() => begin(true)}>
              {run === "idle" ? "Run Qwen" : "Run again"}
            </button>
          )}
        </div>
      </div>
      <p>
        Production should serve <code>r42</code>. The original rule accepts <code>r41</code> on HTTP 200. Can
        Qwen fix the rule and pass all {probes.length} checks?
      </p>
      {run === "idle" && (
        <p className="model-note">
          Qwen2.5 Coder 1.5B · WebGPU · about 870 MB on first run. Inference and tools run in this tab. No API
          key.
        </p>
      )}
      {!running && (
        <details className="hint-agent">
          <summary>Give Qwen a hint</summary>
          <input
            aria-label="Hint for Qwen"
            maxLength={180}
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            placeholder="Try asking Qwen to read the source first"
          />
        </details>
      )}
      {progress && (
        <div className="model-progress" role="status">
          <progress value={progress.value} max={1} />
          <span>{progress.text.split(". ")[0]}</span>
        </div>
      )}
      {lines.length > 0 && (
        <ol aria-label="Qwen tool calls">
          {lines.map((line, i) => (
            <li key={i}>
              <span className="agent-call">{line.call}</span>
              <span>{line.result ?? "Running…"}</span>
              <span className="agent-tokens">{line.tokens} tokens</span>
            </li>
          ))}
        </ol>
      )}
      <div className="patch">
        <span>config.json5 · probeState</span>
        <code className="removed">− {condition(original)}</code>
        {patch && patch !== condition(original) && <code className="added">+ {patch}</code>}
      </div>
      <div role="status">
        {running && !progress && "Qwen is choosing a tool…"}
        {checked && !running && (
          <strong className="added">✓ All checks passed. Try the responses below.</strong>
        )}
        {!checked && run === "passed" && "The config changed after this run."}
        {run === "stopped" && (error || "Stopped. Inspect the last change or reset the task.")}
      </div>
      <div className="probes" aria-label="Sample server responses" role="group">
        {probes.map(({ label, data }) => (
          <button
            key={label}
            aria-pressed={sample === JSON.stringify(data)}
            onClick={() => show(JSON.stringify(data))}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
