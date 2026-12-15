import { diagnosticMessage } from "../../src/utils/describe-value";
import { Service, pollMs, projectActions, operate } from "../../examples/plugins/service/app.mjs";
import { qwen, type Observation } from "../activity";
import type { Files, Guide } from "../guide-api";
import { incident, tools, turn, type ToolStep, type Inspection } from "../repair";
import type { openConsole } from "./console";
import type { Engine } from "./engine";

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
    const capacity = n(qwen.context);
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
      "Tool selection and the reply or edit are separate calls. Totals update when Qwen reports usage, even for a rejected edit. Unreported work is excluded.",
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
function launch(guide: Guide, files: Files, html = files["index.html"]!) {
  const service = new Service(html, files["poster.css"]!);
  guide.installPlugin("service", {
    ...files,
    "index.html": html,
    "service.json": JSON.stringify(service.snapshot()),
  });
  return service;
}

// [LAW:one-source-of-truth] The editor's saved buffer, GET / and the
// downloadable project all come from the same running Service instance.
export function openSession(
  guide: Guide,
  files: Files,
  show: (view: View) => void,
  connect: (progress: (text: string) => void) => Pick<Engine, "infer" | "stop" | "load" | "ready">,
) {
  let service = launch(guide, files);
  let page: Page | null = null;
  let history = "";
  const usage = new Usage();
  let previous: string | undefined;
  let draft: string | undefined;
  let progress = "";
  let latest:
    | ToolStep
    | { action: ToolStep["action"]; state: "interrupted" }
    | { action: ToolStep["action"]; state: "failed"; error: string }
    | undefined;
  function activity() {
    const state = progress || "Idle";
    if (!latest) return { label: state, body: state + " · No tools called yet." };
    const tool = tools[latest.action].call;
    const target = latest.action === "TEST" ? "Test index.html" : tool;
    const title = state + " · " + target;
    switch (latest.state) {
      case "pending":
        return { label: state, body: title + " · pending" };
      case "returned":
        return { label: state + " · ✓ " + tool.split(" ")[0], body: title + " · returned\n" + latest.result };
      case "interrupted":
        return {
          label: state + " · " + tool.split(" ")[0] + " interrupted",
          body: title + " · interrupted before a result",
        };
      case "failed":
        return { label: state + " · " + tool.split(" ")[0] + " failed", body: title + " · " + latest.error };
    }
  }
  let closed = false;
  const model = connect(working);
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
        loaded: model.ready,
      });
  }
  function publish() {
    if (!closed)
      guide.setData(
        "service",
        JSON.stringify({
          ...service.snapshot(),
          agent: { busy: !!progress, label: activity().label, undo: canUndo() },
        }),
      );
  }
  function working(state: string) {
    if (progress === state) return;
    progress = state;
    display();
    publish();
  }
  function interrupt() {
    if (latest?.state === "pending") latest = { action: latest.action, state: "interrupted" };
    if (progress) model.stop();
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
  function save(html: string) {
    if (html === service.app.html) return "Qwen returned the same file. No changes.";
    return "Saved " + commit(html, service.app.html);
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
          "Type a request for Qwen. Follow up in the same session.",
          "/edit <request>   Ask Qwen to rewrite index.html",
          "/source           Print the saved HTML",
          "Select a Candybar reading for evidence and controls.",
          "↑ previous command · Ctrl+C interrupt",
        ].join("\n");
      default:
        return "Unknown command. Type /help.";
    }
  }
  async function execute(message: string, write: Shell["write"]) {
    if (message.startsWith("/") && !message.startsWith("/edit ")) {
      const output = manual(message);
      write(output, "note");
      remember(message + "\n" + output);
      return;
    }
    if (message.length > 600) return write("Use at most 600 characters per message.", "error");
    if (progress) return write("Qwen is still loading. Send your request when it’s ready.", "note");
    working(model.ready ? "Thinking…" : "Loading…");
    try {
      const notes = await turn(
        message,
        {
          source: service.app.html,
          history,
          inspect,
          write: save,
          output(text, step) {
            if (closed) return;
            if (step === "CHAT") return write("Qwen › " + text);
            latest = step;
            if (step.state === "pending") {
              working(step.action === "EDIT" ? "Editing…" : "Reading…");
              write("◆ " + text, "tool");
            } else {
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
        latest = { action: latest.action, state: "failed", error: diagnosticMessage(err) };
      if (!closed) guide.record([{ kind: "interrupt", at: Date.now() }]);
      throw err;
    } finally {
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
    async load() {
      if (closed || progress || model.ready) return;
      working("Loading…");
      try {
        await model.load();
        if (!closed) shell?.write("Qwen ready · type a request and press Enter.", "success");
      } catch (error) {
        if (!closed) shell?.write(diagnosticMessage(error), "error");
      } finally {
        working("");
      }
    },
    // [LAW:decomposition] The site and monitor are live while xterm loads.
    attach(mount: (run: (message: string) => Promise<void>, stop: () => void) => Shell) {
      const console = mount((message) => execute(message, console.write), interrupt);
      shell = console;
      const actions = new Map<string, () => void>();
      for (const name of projectActions) {
        actions.set("plugins.service." + name, () => {
          const result = operate(service, name, () => new Service(service.app.html, files["poster.css"]!));
          service = result.service;
          if (result.refresh) navigate("/");
          else publish();
          remember(result.output);
          console.write(result.output, "note");
        });
      }
      actions.set("plugins.service.usage", () => console.write(usage.explain(), "note"));
      actions.set("plugins.service.tool", () => console.write(activity().body, "note"));
      actions.set("plugins.service.stopQwen", interrupt);
      actions.set("plugins.service.undo", () => {
        if (!canUndo()) return;
        const message = "Restored " + commit(previous!, undefined);
        remember(message);
        console.write(message, "note");
      });
      unbind = guide.bindActions(actions);
      console.write("INBOX · Box office", "heading");
      const ticket = "“" + incident + "”";
      console.write(ticket.length <= console.columns ? ticket.replaceAll("\n", " ") : ticket);
      console.write("Message Qwen or type /help.", "note");
      console.begin();
    },
    close() {
      closed = true;
      globalThis.clearInterval(timer);
      model.stop();
      unbind?.();
      shell?.close();
    },
  };
}
