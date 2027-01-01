import type { WebMotion } from "../../src/bar-window/motion";
import { diagnosticMessage } from "../../src/utils/describe-value";
import { Service, pollMs, projectActions, operate, plainPanel } from "../../examples/plugins/service/app.mjs";
import { assetDirectory, savedProject } from "../../examples/plugins/service/projects.mjs";
import catalog from "../catalog.json";
import type { QwenModel } from "../activity";
import { DefaultAgent, interruptible, type AgentEvent } from "../agent";
import { BrowserEnvironment } from "./browser-environment";
import { ConversationContext } from "./context";
import { QwenModelAdapter, systemTemplate } from "./qwen-model";
import type { Files, Guide } from "../guide-api";
import type { openConsole } from "./console";
import type { Engine, Progress } from "./engine";
import { downloadFile } from "./download";
import type { Agent } from "./shell";

type Shell = Pick<ReturnType<typeof openConsole>, "terminal" | "write" | "begin" | "close">;
export interface Page {
  path: string;
  revision: number;
  loaded: PromiseWithResolvers<Document | null>;
  status: number;
  body: string;
}
export interface View {
  page: Page | null;
  files: Files;
  previous?: Files;
  progress: string;
  loaded: boolean;
  model?: QwenModel;
  activation?: { label: string; click(): void };
}

type Model = Pick<Engine, "infer" | "stop" | "load" | "ready">;
type Trace = NonNullable<WebMotion["trace"]>;
type Evidence = { name: string; target: Trace["target"]; result: Trace["result"] };
type Tool = { code: string } & (
  | { state: "pending" | "interrupted" }
  | { state: "failed"; error: string }
  | { state: "returned"; text: string; evidence?: Evidence; id: string }
);

const { home, styles, project } = catalog.plugins.service;
const core = [home, styles, project];

// The editor, URL routes and kit must agree on one name for each file.
function filename(path: string) {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  if (!parts.length || path.includes("\0")) throw new Error("Expected a file path.");
  return parts.join("/");
}

export function openSession(
  guide: Guide,
  initial: Files,
  show: (view: View) => void,
  connect: (progress: Progress, choice: QwenModel, lost: (error: Error) => void) => Model,
  ui: () => { config: string; apply(text: string): unknown },
) {
  let files: Files = Object.fromEntries(core.map(name => [name, initial[name]!]));
  let service = launch(files);
  let page: Page | null = null;
  let revision = 0;
  let previous: Files | undefined;
  let activation: View["activation"];
  let progress = "";
  let fraction: number | undefined;
  let beat = 0;
  let settled = "Idle";
  let active: AbortController | undefined;
  let closed = false;
  let model: Model | undefined;
  let choice: QwenModel | undefined;
  let shell: Shell | undefined;
  let unbind: (() => void) | undefined;
  let latest: Tool | undefined;
  let evidence: Evidence | undefined;
  let trail: string[] = [];

  // Full programs are in the terminal and trajectory. Keep the result in
  // view on the first page of Candybar’s much smaller activity panel.
  function summary(code: string) {
    const line = code.split("\n", 1)[0]!;
    return line.length < code.length || line.length > 64 ? line.slice(0, 64) + "…" : line;
  }
  function activity() {
    const state = progress || settled;
    if (!latest) return { label: state, body: state + " · No tools called yet." };
    const stage = state + (trail.length > 1 ? " · #" + trail.length : "");
    const code = "\n" + summary(latest.code);
    switch (latest.state) {
      case "pending":
        return { label: stage, body: state + " · JavaScript pending" + code };
      case "returned": {
        const { evidence, id, text } = latest;
        const reading = evidence && evidence.result !== "returned" ? " · " + evidence.result : "";
        return {
          label: stage + " · ✓ " + (evidence?.name ?? "JS") + reading,
          body: state + " · JavaScript returned" + code + "\n" + text,
          call: evidence && { id, target: evidence.target, result: evidence.result },
        };
      }
      case "interrupted":
        return { label: state + " · JS interrupted", body: "JavaScript interrupted before a result" + code };
      case "failed":
        return { label: state + " · JS failed", body: "JavaScript failed" + code + "\n" + latest.error };
    }
  }
  function display() {
    if (!closed) show({ page, files, previous, progress, loaded: model?.ready ?? false, model: choice, activation });
  }
  function publish() {
    if (closed) return;
    const { call, label, body } = activity();
    const calls = trail.length > 1 ? trail.map((line, i) => (i + 1) + " · " + line) : [];
    guide.setData(
      "service",
      JSON.stringify({
        ...service.snapshot(),
        agent: {
          busy: !!progress, fraction, beat, call, label,
          details: plainPanel([...calls, body].join("\n")),
          undo: !!previous && !progress,
        },
      }),
    );
  }
  function working(state: string, reading?: Parameters<Progress>[1]) {
    const portion = reading?.kind === "loading" ? reading.fraction : undefined;
    const now = Date.now();
    const pulse = reading?.kind === "output" && now - beat >= 140;
    if (progress === state && fraction === portion && !pulse) return;
    if (!progress && state) {
      beat = 0;
      settled = "Ready";
    }
    if (pulse) beat = now;
    fraction = portion;
    progress = state;
    display();
    publish();
  }
  function interrupt() {
    if (!active) return false;
    active.abort(new Error("Interrupted"));
    model?.stop();
    return true;
  }
  function failed(error: unknown, interrupted: boolean) {
    if (closed) return;
    settled = interrupted ? "Interrupted" : "Failed";
    if (latest?.state === "pending")
      latest = interrupted
        ? { code: latest.code, state: "interrupted" }
        : { code: latest.code, state: "failed", error: diagnosticMessage(error) };
    shell?.write(diagnosticMessage(error), "error");
    if (!interrupted) shell?.write("Send a message to retry, or choose another model.", "note");
    display();
    publish();
  }
  function navigate(path: string) {
    if (closed) return;
    const result = service.get(path);
    // [LAW:no-ambient-temporal-coupling] A navigation can commit before
    // React mounts its iframe. Each document settles its own readers.
    if (result && page && path.includes("#") && page.path.split("#")[0] === path.split("#")[0]) {
      page = { ...page, path };
    } else {
      page?.loaded.resolve(null);
      page = result ? { path, revision: ++revision, loaded: Promise.withResolvers<Document | null>(), ...result } : null;
    }
    display();
    publish();
  }

  // [LAW:one-source-of-truth] The running app, preview and kit share one
  // saved revision. Restoring it also restores the stylesheet and scripts.
  function launch(next: Files) {
    const { [home]: html, [styles]: css, [project]: manifest, ...assets } = next;
    const app = new Service(savedProject(manifest), html!, css!, "", assets);
    const kit = { ...initial };
    for (const [name, text] of Object.entries(next)) kit[core.includes(name) ? name : assetDirectory + "/" + name] = text;
    kit["service.json"] = JSON.stringify(app.snapshot());
    guide.installPlugin("service", kit);
    return app;
  }
  function commit(next: Files, prior?: Files) {
    if (closed) throw new Error("Workspace closed");
    const detail = service.detail;
    service = launch(next);
    service.detail = detail;
    previous = prior;
    files = next;
    navigate("/");
    return "server " + service.state + "\n" + service.report();
  }
  function undo() {
    if (!previous) throw new Error("No saved edit to undo.");
    return "Restored project · " + commit(previous);
  }

  // A click handler invokes the callback itself, while the browser still
  // grants transient activation. No replay or synthetic click can provide it.
  function onClick(label: string, action: () => unknown) {
    if (!active) throw new Error("Start a turn to request a click.");
    if (activation) throw new Error("A button is already waiting for a click.");
    const { signal } = active;
    const pending = Promise.withResolvers<unknown>();
    const abort = () => pending.reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const button = {
      label,
      click() {
        if (activation !== button) return;
        activation = undefined;
        working("Running JS…");
        try {
          pending.resolve(action());
        } catch (error) {
          pending.reject(error);
        }
      },
    };
    activation = button;
    working("Waiting for click…");
    return pending.promise.finally(() => signal.removeEventListener("abort", abort));
  }

  // [LAW:effects-at-boundaries] These are conveniences in ordinary page
  // JavaScript. Read the current documents and live owners on every access.
  const tools = {
    guide, navigate, onClick, undo,
    async ready() { return page ? page.loaded.promise : null; },
    get ui() { return ui(); },
    get config() { return ui().config; },
    set config(text: string) { ui().apply(text); },
    apply(text: string) { return ui().apply(text); },
    get terminal() { return shell!.terminal; },
    get preview() { return document.querySelector<HTMLIFrameElement>(".site-preview iframe")?.contentDocument; },
    get bar() { return document.querySelector<HTMLIFrameElement>("iframe.candybar")?.contentDocument; },
    get service() { return service; },
    get files() {
      // An assignment through the file view uses the same commit as a batch save.
      return new Proxy({ ...files }, {
        get(target, name) {
          return Reflect.get(target, typeof name === "string" && name.includes("/") ? filename(name) : name);
        },
        set(target, name: string, content: string) {
          tools.save({ [name]: content });
          return Reflect.set(target, filename(name), content);
        },
      });
    },
    get model() { return model; },
    save(changes: Files | string) {
      const patch = typeof changes === "string" ? { [home]: changes } :
        Object.fromEntries(Object.entries(changes).map(([name, text]) => [filename(name), text]));
      const names = Object.keys(patch).filter(name => patch[name] !== files[name]);
      if (!names.length) return "No changes.";
      const next = { ...files, ...patch };
      // A file cannot also be a directory. Detect the entire conflict
      // before replacing the last complete project in the kit.
      for (const [name, text] of Object.entries(next)) {
        if (typeof text !== "string") throw new Error("Expected text for " + name);
        for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) {
          const parent = name.slice(0, i);
          if (Object.hasOwn(next, parent)) throw new Error(parent + " is already a file.");
        }
      }
      const report = commit(next, files);
      evidence = { name: "Edit", target: "server", result: "returned" };
      return "Saved " + names.join(", ") + " · " + report;
    },
    check() {
      const report = service.check();
      evidence = { name: "Test", target: "tests", result: service.snapshot().failed ? "fail" : "pass" };
      return report;
    },
    health() {
      const response = service.probe();
      evidence = { name: "GET", target: "health", result: service.state === "running" && service.status === 200 ? "pass" : "fail" };
      return response;
    },
    logs() {
      const state = service.snapshot();
      evidence = { name: "Read", target: "boot", result: state.errors ? "fail" : state.warnings ? "warn" : "pass" };
      return service.app.logs.join("\n");
    },
    routes() {
      evidence = { name: "Read", target: "server", result: "returned" };
      return service.endpoints();
    },
    access() {
      evidence = { name: "Read", target: "server", result: "returned" };
      return service.recent();
    },
    download: downloadFile,
  };

  // [LAW:nothing-unseen] Each generation has one usage record. Match each
  // action's start and result across the conversation, terminal and bar.
  const adapter = new QwenModelAdapter((request) => {
    if (!model) throw new Error("Qwen is unavailable. Try /js or use Candybar and the site.");
    return model.infer(request);
  }, () => choice?.id ?? "Qwen");
  const env = new BrowserEnvironment(tools);
  const agent = new DefaultAgent(adapter, env, new ConversationContext(), { systemTemplate }, report);
  function report(event: AgentEvent) {
    if (closed) return;
    const at = Date.now();
    switch (event.kind) {
      case "message": {
        const { message } = event;
        if (message.role === "observation" && message.formatError) shell!.write(message.content, "error");
        if (message.role !== "assistant") break;
        const { id, input, output, actions, prose, truncated } = message.extra;
        guide.record([{
          kind: "response", at, message: "msg-" + id, request: "req-" + id,
          usage: { input_tokens: input, output_tokens: output, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          calls: actions.map(({ id }) => ({ id, name: "JavaScript" })),
          stop: actions.length ? "tool_use" : truncated ? "max_tokens" : "end_turn",
        }]);
        if (prose) shell!.write("Qwen › " + prose);
        break;
      }
      case "pending":
        evidence = undefined;
        latest = { state: "pending", code: event.call.code };
        trail.push(summary(event.call.code));
        working("Running JS…");
        shell!.write("◆ " + trail.length + " · JavaScript\n" + event.call.code, "tool");
        break;
      case "result": {
        const { call, text, failed } = event;
        latest = failed ? { state: "failed", code: call.code, error: text }
          : { state: "returned", ...call, text, evidence };
        trail[trail.length - 1] += " · " + (failed ? "failed" : evidence?.result ?? "returned");
        guide.record([{ kind: "result", at, ids: [call.id], failed }]);
        working("Thinking…");
        shell!.write(text, failed ? "error" : "normal");
        break;
      }
    }
  }

  function offer(message: string, write: Shell["write"]) {
    if (message === "/help") return async () => write([
      "Talk to Qwen or ask it to change anything in this tab, including its own tools.",
      "/idea   Show the starter’s suggestion     /source   Show the saved page",
      "/js <code>   Run JavaScript with agent, tools and signal",
      "/trajectory   Download messages, actions, observations and usage",
      "↑ previous message · Shift+Enter new line · Ctrl+C interrupt",
    ].join("\n"), "note");
    if (message === "/trajectory") return async () => {
      downloadFile("qwen.trajectory.json", JSON.stringify(agent.serialize(), null, 2), "application/json");
    };
    if (message === "/source") return async () => write(files["index.html"]!);
    if (message === "/idea") return async () => write(service.app.project.request, "note");
    if (active) return undefined;
    return async () => {
      const manual = message.startsWith("/js ");
      active = new AbortController();
      const { signal } = active;
      try {
        if (manual) {
          working("Running JS…");
          const result = await interruptible(signal, env.execute({ id: "manual", code: message.slice(4) }, agent, signal));
          write(result.text, result.failed ? "error" : "normal");
          return result;
        }
        working(model?.ready ? "Thinking…" : "Loading…");
        guide.record([{ kind: "prompt", at: Date.now() }]);
        trail = [];
        const result = await agent.run(message, signal, { resume: true });
        if (result.exit_status !== "Submitted") {
          if (signal.aborted && !closed) guide.record([{ kind: "interrupt", at: Date.now() }]);
          failed(new Error(agent.messages.at(-1)!.content), signal.aborted);
        }
        return result;
      } catch (error) {
        if (!closed && signal.aborted && !manual) guide.record([{ kind: "interrupt", at: Date.now() }]);
        failed(error, signal.aborted);
        return {
          exit_status: signal.aborted ? "Interrupted" : "Error",
          submission: "",
          exception_str: diagnosticMessage(error),
        };
      } finally {
        active = undefined;
        activation = undefined;
        working("");
      }
    };
  }

  navigate("/");
  const timer = globalThis.setInterval(() => {
    if (service.get("/health")) publish();
  }, pollMs);
  return {
    agent,
    send(message: string) {
      if (closed) throw new Error("Workspace closed");
      const run = offer(message, shell!.write);
      if (!run) throw new Error("Qwen is busy.");
      return run();
    },
    navigate,
    interrupt,
    async load(next: QwenModel) {
      if (closed || active) return false;
      if (model?.ready && choice === next) return true;
      if (choice !== next) {
        model?.stop();
        choice = next;
        model = connect(working, next, (error) => failed(error, false));
        guide.setQwenModel(next);
      }
      active = new AbortController();
      working("Loading…");
      try {
        await model!.load();
      } catch (error) {
        failed(error, active.signal.aborted);
      } finally {
        active = undefined;
        working("");
      }
      return model?.ready ?? false;
    },
    attach(mount: (agent: Agent) => Shell) {
      const console = mount({ offer: (message) => offer(message, console.write), interrupt });
      shell = console;
      const actions = new Map<string, () => void>();
      for (const name of projectActions) {
        actions.set("plugins.service." + name, () => {
          const result = operate(service, name, () => launch(files));
          service = result.service;
          if (result.refresh) navigate("/");
          else publish();
        });
      }
      actions.set("plugins.service.stopQwen", interrupt);
      actions.set("plugins.service.undo", () => {
        if (!active && previous) undo();
      });
      unbind = guide.bindActions(actions);
      console.write("Qwen · " + service.app.project.title, "heading");
      console.write("Chat, build something in the preview or change this page.", "note");
      console.write("Try /idea for a starting point or /help for controls.", "note");
      console.begin("");
    },
    close() {
      closed = true;
      page?.loaded.resolve(null);
      globalThis.clearInterval(timer);
      active?.abort(new Error("Workspace closed"));
      model?.stop();
      model = undefined;
      unbind?.();
      shell?.close();
    },
  };
}
