import type { WebMotion } from "../../src/bar-window/motion";
import { diagnosticMessage } from "../../src/utils/describe-value";
import { Service, pollMs, projectActions, operate } from "../../examples/plugins/service/app.mjs";
import { parsePage } from "../../examples/plugins/service/html.mjs";
import { savedProject, type Project } from "../../examples/plugins/service/projects.mjs";
import { qwenContext, type Observation, type QwenModel } from "../activity";
import type { Files, Guide } from "../guide-api";
import { tools, turn, type ToolStep, type Inspection, type Outcome } from "../repair";
import { change, guide, play, savedGame } from "../game/tools";
import type { openConsole } from "./console";
import type { Engine, Progress } from "./engine";
import type { Agent } from "./shell";

// [LAW:one-source-of-truth] Count the reports that reach the transcript,
// including the selector and a rejected edit. Never estimate streamed work.
class Usage {
  private calls = 0;
  private input = 0;
  private output = 0;
  private last = 0;
  record(event: Observation) {
    if (event.kind !== "response" || !event.usage) return;
    this.last = event.usage.input_tokens;
    this.calls++;
    this.input += this.last;
    this.output += event.usage.output_tokens;
  }
  explain() {
    const n = (value: number) => value.toLocaleString("en-US");
    const capacity = n(qwenContext);
    if (!this.calls)
      return (
        "No usage reported yet. Qwen has a " +
        capacity +
        " token context window. Counts update after each model call."
      );
    return [
      "Latest input   " + n(this.last) + " / " + capacity + " context tokens",
      "Session total  " +
        n(this.input + this.output) +
        " tokens · " +
        this.calls +
        " reported call" +
        (this.calls === 1 ? "" : "s"),
      "               " + n(this.input) + " input + " + n(this.output) + " output",
      "Each call counts its own instructions, request and any history, source or tool results it receives.",
      "Planning, action choices, edits and the final reply count separately. Rejected edits count too. Unreported work is excluded.",
    ].join("\n");
  }
}

type Shell = Pick<ReturnType<typeof openConsole>, "columns" | "write" | "begin" | "close">;
export interface Page {
  path: string;
  status: number;
  body: string;
}
export interface View {
  page: Page | null;
  source: string;
  draft?: string;
  previous?: string;
  progress: string;
  loaded: boolean;
}

// [LAW:no-ambient-temporal-coupling] Publish startup before the first render,
// even if the terminal bundle has not arrived yet.
// [LAW:one-source-of-truth] The saved project.json names the project whose
// checks judge each launch and undo, as it does in the downloaded kit. A
// restart keeps the running service's project.
function launch(guide: Guide, files: Files, html = files["index.html"]!) {
  const saved = { ...files, "index.html": html };
  const service = new Service(savedProject(files["project.json"]), saved);
  guide.installPlugin("service", { ...saved, "service.json": JSON.stringify(service.snapshot()) });
  return service;
}

type RunTurn = typeof turn;
// [LAW:dataflow-not-control-flow] Everything a project's medium changes about
// the session, in its own entry: the command that writes the page, which
// waits while Qwen works as a request does; how a message runs, as a request
// to its agent or as that command; and the help that names them.
const media: Record<Project["medium"], {
  writer: string;
  help: string[];
  run(message: string, act: { ask(runTurn: RunTurn): Promise<void>; set(settings: string): void }): Promise<void> | void;
}> = {
  page: {
    writer: "/edit ",
    help: [
      "Give Qwen a task. It can investigate, edit and check its work in one turn.",
      "/edit <request>   Start with an edit to index.html",
      "/source           Print the saved HTML",
    ],
    // A page's agent reads its own /edit.
    run: (_, act) => act.ask(turn),
  },
  game: {
    writer: "/game ",
    help: guide,
    run: (message, act) => (message.startsWith("/game ") ? act.set(message.slice("/game ".length)) : act.ask(play)),
  },
};

type Model = Pick<Engine, "infer" | "stop" | "load" | "ready">;

// [LAW:one-source-of-truth] The editor's saved buffer, GET / and the
// downloadable project all come from the same running Service instance.
export function openSession(
  guide: Guide,
  files: Files,
  show: (view: View) => void,
  connect: (progress: Progress, choice: QwenModel, lost: (error: Error) => void) => Model,
) {
  let service = launch(guide, files);
  let page: Page | null = null;
  let history = "";
  const usage = new Usage();
  let previous: string | undefined;
  let draft: string | undefined;
  let progress = "";
  let fraction: number | undefined;
  let beat = 0;
  let settled = "Idle";
  let active: AbortController | undefined;
  let call: WebMotion["trace"];
  // Capture evidence at the return, while a later manual operation cannot
  // yet change what the agent saw. A file save only confirms a write.
  function returned(id: string, action: ToolStep["action"]): WebMotion["trace"] {
    const state = service.snapshot();
    switch (action) {
      case "HEALTH":
        return {
          id,
          target: "health",
          result: state.state === "running" && state.status === 200 ? "pass" : "fail",
        };
      case "TEST":
        return { id, target: "tests", result: state.failed ? "fail" : "pass" };
      case "LOGS":
        return {
          id,
          target: "boot",
          result: state.errors ? "fail" : state.warnings ? "warn" : "pass",
        };
      case "EDIT":
      case "ROUTES":
      case "ACCESS":
        return { id, target: "server", result: "returned" };
      case "SOURCE":
        return;
    }
  }
  let latest:
    | ToolStep
    | { action: ToolStep["action"]; state: "interrupted" }
    | undefined;
  let trail: string[] = [];
  function activity() {
    const state = progress || settled;
    if (!latest) return { label: state, body: state + " · No tools called yet." };
    const tool = tools[latest.action].call;
    const name = tool.startsWith("Read ") ? tool : tool.split(" ")[0];
    const target = latest.action === "TEST" ? "Test index.html" : tool;
    const title = state + " · " + target;
    const stage = state + (trail.length > 1 ? " · #" + trail.length : "");
    switch (latest.state) {
      case "pending":
        return { label: stage, body: title + " · pending" };
      case "returned":
        const reading = call && call.result !== "returned" ? " · " + call.result : "";
        return {
          label: stage + " · ✓ " + name + reading,
          body: title + " · returned\n" + latest.result,
        };
      case "interrupted":
        return {
          label: state + " · " + name + " interrupted",
          body: title + " · interrupted before a result",
        };
      case "failed":
        return {
          label: state + " · " + name + " failed",
          body: title + " · " + latest.error,
        };
    }
  }
  let closed = false;
  let model: Model | undefined;
  let choice: QwenModel | undefined;
  let shell: Shell | undefined;
  let unbind: (() => void) | undefined;

  function display() {
    if (!closed)
      show({
        page,
        source: service.app.html,
        draft,
        previous,
        progress,
        loaded: model?.ready ?? false,
      });
  }
  function publish() {
    if (!closed)
      guide.setData(
        "service",
        JSON.stringify({
          ...service.snapshot(),
          agent: {
            busy: !!progress,
            fraction,
            beat,
            call,
            label: activity().label,
            undo: canUndo(),
          },
        }),
      );
  }
  function working(state: string, reading?: Parameters<Progress>[1]) {
    const portion = reading?.kind === "loading" ? reading.fraction : undefined;
    // Output brightens a band. It is neither a token count nor a progress estimate.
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
    if (latest?.state === "pending") latest = { action: latest.action, state: "interrupted" };
    const working = !!progress;
    if (working) {
      active?.abort(new Error("Interrupted"));
      model?.stop();
    }
    return working;
  }
  // [LAW:single-enforcer] Every way Qwen stops short is reported here: an
  // interrupt, a failed load or turn, and a worker lost between requests.
  // Only a failure needs a way forward.
  function failed(error: unknown, interrupted: boolean) {
    settled = interrupted ? "Interrupted" : "Failed";
    if (closed) return;
    shell?.write(diagnosticMessage(error), "error");
    if (!interrupted) shell?.write("Send a message to retry, or choose another model.", "note");
    display();
    publish();
  }
  // Manual commands never reach Qwen, so they run while it loads or works.
  function manualCommand(message: string) {
    return message.startsWith("/") && !message.startsWith(media[service.app.project.medium].writer);
  }
  // [LAW:single-enforcer] The session alone decides whether a message can
  // run now. A message that needs Qwen waits while Qwen is busy.
  function offer(message: string, write: Shell["write"]) {
    if (progress && !manualCommand(message)) return undefined;
    return () => execute(message, write);
  }
  function navigate(path: string) {
    if (closed) return;
    const result = service.get(path);
    page = result ? { path, ...result } : null;
    display();
    publish();
  }
  function inspect(tool: Inspection): string {
    switch (tool) {
      case "ACCESS":
        return service.recent();
      case "LOGS":
        return service.app.logs.join("\n");
      case "SOURCE":
        return service.app.html.trim();
      case "ROUTES":
        return service.endpoints();
      case "HEALTH": {
        const response = service.probe();
        publish();
        return response;
      }
      case "TEST": {
        const report = service.check();
        publish();
        return report;
      }
    }
  }
  function canUndo() {
    return previous !== undefined && !progress;
  }
  function commit(html: string, prior: string | undefined) {
    service = launch(guide, files, html);
    previous = prior;
    draft = undefined;
    navigate("/");
    return "index.html · server " + service.state + "\n" + service.report();
  }
  // [LAW:single-enforcer] Every edit, the model's or a visitor's /game, crosses
  // this boundary. Undo restores a previously saved file, which can predate
  // this acceptance rule.
  function savePage(html: string): Outcome {
    // Only validation errors are recoverable. A failed launch or render
    // must surface to the visitor instead of inviting another write.
    try {
      parsePage(html);
    } catch (error) {
      return { state: "failed", error: diagnosticMessage(error) };
    }
    if (html === service.app.html)
      return { state: "returned", result: "Qwen returned the same file. No changes." };
    return { state: "returned", result: "Saved " + commit(html, service.app.html) };
  }
  function remember(text: string) {
    history = (history + "\n" + text).slice(-1500);
  }
  function manual(command: string) {
    switch (command) {
      case "/source":
        return tools.SOURCE.call + "\n" + inspect("SOURCE");
      case "/help":
        return [
          ...media[service.app.project.medium].help,
          "Select a Candybar reading for evidence and controls.",
          "↑ previous command · Ctrl+C interrupt",
        ].join("\n");
      default:
        return "Unknown command. Type /help.";
    }
  }
  // [LAW:single-enforcer] The visitor's settings change the game through the
  // same change as Qwen's, so undo, the checks and the download follow.
  function setGame(settings: string, write: Shell["write"]) {
    let outcome: Outcome;
    try {
      outcome = change({ savePage }, savedGame(service.app.html), settings.replaceAll(";", "\n"));
    } catch (error) {
      outcome = { state: "failed", error: diagnosticMessage(error) };
    }
    const output = outcome.state === "failed" ? outcome.error : outcome.result;
    write(output, outcome.state === "failed" ? "error" : "note");
    remember("/game " + settings + "\n" + output);
  }
  async function execute(message: string, write: Shell["write"]) {
    if (message.length > 600) return write("Use at most 600 characters per message.", "error");
    if (manualCommand(message)) {
      const output = manual(message);
      write(output, "note");
      remember(message + "\n" + output);
      return;
    }
    return media[service.app.project.medium].run(message, {
      ask: (runTurn) => ask(runTurn, message, write),
      set: (settings) => setGame(settings, write),
    });
  }
  async function ask(runTurn: RunTurn, message: string, write: Shell["write"]) {
    if (!model) return write("Qwen is unavailable. You can still use Candybar and the site.", "error");
    active = new AbortController();
    working(model.ready ? "Thinking…" : "Loading…");
    try {
      const steps: string[] = [];
      const notes = await runTurn(
        message,
        {
          get source() { return service.app.html; },
          brief: service.app.project.brief,
          signal: active.signal,
          status() {
            const s = service.snapshot();
            return "Current Candybar readings: server " + s.state + ", /health " +
              (s.state === "running" ? s.status : "offline") + ", tests " + s.passed + " passed, " + s.failed + " failed.";
          },
          history,
          inspect,
          savePage,
          output(text, step) {
            if (closed) return;
            if (step === "PLAN") return write("Plan · " + text, "note");
            if (step === "HALT") {
              settled = "Stopped early";
              return write(text, "note");
            }
            if (step === "CHAT") return write("Qwen › " + text);
            latest = step;
            call = step.state === "returned" ? returned(step.id, step.action) : undefined;
            if (step.state === "pending") {
              steps.push(text);
              trail = steps;
              working(step.action === "EDIT" ? "Editing…" : step.action === "TEST" ? "Testing…" : "Reading…");
              write("◆ " + steps.length + " · " + text, "tool");
            } else {
              draft = undefined;
              const result = step.state === "failed" ? "failed" : call?.result ?? "returned";
              steps[steps.length - 1] += " · " + result;
              working("Thinking…");
              write(text);
            }
          },
          preview(html) {
            draft = html;
            display();
          },
          record(event) {
            if (closed) return;
            usage.record(event);
            guide.record([event]);
          },
          now: Date.now,
          id: crypto.randomUUID(),
        },
        model.infer,
      );
      remember(notes);
    } catch (err) {
      if (latest?.state === "pending")
        latest = {
          id: latest.id,
          action: latest.action,
          state: "failed",
          error: diagnosticMessage(err),
        };
      if (!closed) guide.record([{ kind: "interrupt", at: Date.now() }]);
      failed(err, active.signal.aborted);
    } finally {
      active = undefined;
      draft = undefined;
      working("");
    }
  }

  navigate("/");
  // Only this mounted project polls. Reading the logs, interrupting Qwen
  // and testing a file never reset the observation window.
  const timer = globalThis.setInterval(() => {
    if (service.get("/health")) publish();
  }, pollMs);
  return {
    navigate,
    interrupt,
    async load(next: QwenModel) {
      if (closed || progress || (model?.ready && choice === next)) return;
      // [LAW:no-ambient-temporal-coupling] A worker owns one model. Keep the
      // workspace and its history while replacing the worker on a model change.
      if (choice !== next) {
        model?.stop();
        choice = next;
        // [LAW:no-ambient-temporal-coupling] A turn waits only on inference,
        // so a worker error during a turn fails the request in flight. This
        // runs only when Qwen is idle and the model it held is gone.
        model = connect(working, next, (error) => failed(error, false));
        guide.setQwenModel(next);
      }
      if (!model) throw new Error("No Qwen model selected.");
      active = new AbortController();
      working("Loading…");
      try {
        await model.load();
      } catch (error) {
        failed(error, active.signal.aborted);
      } finally {
        active = undefined;
        working("");
      }
    },
    // [LAW:decomposition] The site and monitor are live while xterm loads.
    attach(mount: (agent: Agent) => Shell) {
      const console = mount({ offer: (message) => offer(message, console.write), interrupt });
      shell = console;
      const actions = new Map<string, () => void>();
      for (const name of projectActions) {
        actions.set("plugins.service." + name, () => {
          const result = operate(service, name, () => new Service(service.app.project, service.app.files));
          service = result.service;
          if (result.refresh) navigate("/");
          else publish();
          remember(result.output);
          console.write(result.output, "note");
        });
      }
      actions.set("plugins.service.usage", () => console.write(usage.explain(), "note"));
      actions.set("plugins.service.tool", () => {
        const calls = trail.length > 1 ? trail.map((line, i) => (i + 1) + " · " + line) : [];
        console.write([...calls, activity().body].join("\n"), "note");
      });
      actions.set("plugins.service.stopQwen", interrupt);
      actions.set("plugins.service.undo", () => {
        if (!canUndo()) return;
        const message = "Restored " + commit(previous!, undefined);
        remember(message);
        console.write(message, "note");
      });
      unbind = guide.bindActions(actions);
      const { title, brief, request } = service.app.project;
      console.write("INBOX · " + title, "heading");
      const quoted = "“" + brief + "”";
      console.write(quoted.length <= console.columns ? quoted.replaceAll("\n", " ") : quoted);
      console.write("Edit the request below or write your own. Type /help.", "note");
      console.begin(request);
    },
    close() {
      closed = true;
      globalThis.clearInterval(timer);
      active?.abort(new Error("Workspace closed"));
      model?.stop();
      unbind?.();
      shell?.close();
    },
  };
}
