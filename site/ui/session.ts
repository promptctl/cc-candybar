import { diagnosticMessage } from "../../src/utils/describe-value";
import { Service, pollMs, routes, tests } from "../../examples/plugins/service/app.mjs";
import type { Files, Guide } from "../guide-api";
import { incident, tools, turn, type Inspection } from "../repair";
import type { openConsole } from "./console";
import type { Engine } from "./engine";

type Shell = ReturnType<typeof openConsole>;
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

const commands = {
  "/access": "ACCESS",
  "/health": "HEALTH",
  "/test": "TEST",
  "/routes": "ROUTES",
  "/source": "SOURCE",
} satisfies Record<string, Inspection>;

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
  let previous: string | undefined;
  let draft: string | undefined;
  let progress = "";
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
      guide.setData("service", JSON.stringify({ ...service.snapshot(), agent: progress || undefined }));
  }
  function working(state: string) {
    if (progress === state) return;
    progress = state;
    display();
    publish();
  }
  function interrupt() {
    if (progress) model.stop();
  }
  function navigate(path: string) {
    if (closed) return;
    const result = service.get(path);
    page = result ? { path, ...result } : null;
    display();
    publish();
  }
  function testOutput() {
    return service.results.map((test) => (test.passed ? "PASS  " : "FAIL  ") + test.name).join("\n");
  }
  function inspect(tool: Inspection): string {
    switch (tool) {
      case "ACCESS":
        return service.access.join("\n") || "No requests yet.";
      case "LOGS":
        return service.app.logs.join("\n");
      case "SOURCE":
        return service.app.html.trim();
      case "ROUTES":
        return routes.map((path) => "GET " + path).join("\n");
      case "HEALTH": {
        const response = service.get("/health");
        publish();
        return response ? response.status + " " + response.body : "No response · server " + service.state;
      }
      case "TEST":
        service.results = tests(service.app);
        publish();
        return testOutput();
    }
  }
  function save(html: string) {
    if (html === service.app.html) return "Qwen returned the same file. No changes.";
    previous = service.app.html;
    service = launch(guide, files, html);
    draft = undefined;
    navigate("/");
    return "Saved index.html · server " + service.state + "\n" + testOutput();
  }
  function remember(text: string) {
    history = (history + "\n" + text).slice(-1500);
  }
  function manual(command: string) {
    if (Object.hasOwn(commands, command)) {
      const tool = commands[command as keyof typeof commands];
      return tools[tool].call + "\n" + inspect(tool);
    }
    switch (command) {
      case "/stop":
        service.state = "stopped";
        navigate("/");
        return "Server stopped";
      case "/restart":
        service = new Service(service.app.html, files["poster.css"]!);
        navigate("/");
        return service.app.logs.join("\n");
      case "/undo":
        if (!previous) return "No edit to undo.";
        return save(previous);
      case "/help":
        return [
          "Type a request for Qwen. Follow up in the same session.",
          "/edit <request>   Ask Qwen to rewrite index.html",
          "/access   /routes   /health   /source",
          "/test   /stop     /restart  /undo",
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
          output(text, action) {
            if (closed) return;
            if (action === "CHAT") write("Qwen › " + text);
            else if (action) {
              working(action === "EDIT" ? "Editing…" : "Reading…");
              write("◆ " + text, "tool");
            } else write(text);
          },
          preview(html) {
            draft = html;
            display();
          },
          record(event) {
            if (!closed) guide.record([event]);
          },
          now: Date.now,
          id: crypto.randomUUID(),
        },
        model.infer,
      );
      remember(notes);
    } catch (err) {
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
      unbind = guide.bindActions(
        new Map([["plugins.service.logs", () => console.write(service.control("logs"), "note")]]),
      );
      console.write("INBOX   ·   Box office", "heading");
      console.write("“" + incident + "”");
      console.write("\nMessage Qwen or type /help.", "note");
      console.write("WebGPU · ~870 MB on first load", "note");
      console.begin();
    },
    submit(command: string) {
      if (!shell) return;
      if (!progress) return shell.submit(command);
      // Keep diagnostics available while the model occupies the prompt.
      if (Object.hasOwn(commands, command)) shell.write(manual(command), "note");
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
