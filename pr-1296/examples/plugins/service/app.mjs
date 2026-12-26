import { pathname, posterStylesheet as css, readPage, route } from "./html.mjs";
export { route };

const home = "/";
const health = "/health";

/** @typedef {import("./projects.mjs").Project} Project */

/** @param {Project} project @param {string} title @param {string} message */
const page = (project, title, message) =>
  "<!doctype html><title>" +
  title +
  '</title><link rel="stylesheet" href="' +
  css +
  '"><main><small>' +
  project.title +
  "</small><h1>" +
  title +
  "</h1><p>" +
  message +
  '</p><a href="/">← Home</a></main>';

/** @param {Project} project @param {string} html @param {string} styles */
export function start(project, html, styles, failure = "") {
  const review = project.review(readPage(html));
  // [LAW:dataflow-not-control-flow] An empty homepage is one more startup
  // error beside the project's own.
  const errors = [...(html.trim() ? [] : ["Empty homepage"]), ...review.errors, ...(failure ? [failure] : [])];
  const { warnings, checks } = review;
  const ok = warnings.length === 0 && errors.length === 0;
  // [LAW:one-source-of-truth] The one route table: get() serves from it and
  // the Server control lists it, in the preview and in Node alike.
  /** @type {Map<string, () => { status: number, body: string }>} */
  const served = new Map([
    [home, () => ({ status: 200, body: html })],
    [css, () => ({ status: 200, body: styles })],
    ...Object.entries(project.pages).map(([path, own]) =>
      /** @type {const} */ ([path, () => ({ status: 200, body: page(project, own.title, own.message) })])),
    [health, () => ({
      status: ok ? 200 : 503,
      body: JSON.stringify({ status: ok ? "ready" : "degraded", warnings, errors }),
    })],
  ]);
  const routes = [...served.keys()];
  // [LAW:nothing-unseen] The log names the project whose checks judge the
  // page, as project.json chose it.
  const logs = [
    "INFO  Project · " + project.title + " (" + project.id + ")",
    ...warnings.map((line) => "WARN  " + line),
    ...errors.map((line) => "ERROR " + line),
    errors.length ? "INFO  Startup aborted" : "INFO  Listening · " + routes.join("  "),
  ];
  /** @param {string} location */
  const get = (location) =>
    (served.get(pathname(location)) ?? (() => ({ status: 404, body: page(project, "404", "That page doesn’t exist.") })))();
  return { project, html, styles, routes, checks, logs, errors, warnings, get };
}

/** @param {ReturnType<typeof start>} app */
export function tests(app) {
  return [
    { name: "Server can start", passed: !app.errors.length },
    ...app.checks,
    { name: "GET /health returns 200", passed: app.get(health).status === 200 },
  ];
}

export const pollMs = 2000;

// [LAW:effects-at-boundaries] Panel text is rendered inside Candybar
// templates, which decode SGR/OSC-8 and emit raw control chars into Juiced
// xterm. Strip escape sequences and normalize control chars at this boundary.
export function plainPanel(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g, "")
    .replace(/[\p{Cc}]/gu, (c) => (c === "\n" ? c : " "));
}

// [LAW:decomposition] Only an actual request advances the counters. A new
// process owns its own log and probe history. Stopping leaves evidence intact.
export class Service {
  /** @param {Project} project @param {string} html @param {string} styles */
  constructor(project, html, styles, failure = "") {
    this.app = start(project, html, styles, failure);
    this.state = this.app.errors.length ? "failed" : "running";
    /** @type {"" | "server" | "logs" | "results" | "test" | "probe"} */
    this.detail = "";
    /** @type {{ line: string, summary: string } | null} */
    this.lastProbe = null;
    this.results = tests(this.app);
    this.probes = 0;
    this.failures = 0;
    this.status = 0;
    /** @type {{ line: string, count: number }[]} */
    this.access = [];
    if (this.state === "running") this.get(health);
  }

  /** @param {string} location */
  get(location) {
    if (this.state !== "running") return null;
    const response = this.app.get(location);
    if (pathname(location) === health) {
      this.status = response.status;
      this.probes++;
      if (response.status !== 200) this.failures++;
    }
    // A long model response can span many polls. Preserve the request
    // that prompted the investigation while still counting every probe.
    const line = "GET " + location.split("#", 1)[0] + " → " + response.status;
    const last = this.access.at(-1);
    if (last?.line === line) last.count++;
    else this.access = [...this.access.slice(-11), { line, count: 1 }];
    return response;
  }

  recent() {
    return this.access.map(({ line, count }) => count === 1 ? line : line + " × " + count).join("\n") || "No requests yet.";
  }

  endpoints() {
    return this.app.routes.map((path) => "GET " + path).join("\n");
  }

  report() {
    return this.results.map((test) => (test.passed ? "PASS  " : "FAIL  ") + test.name).join("\n");
  }

  check() {
    this.results = tests(this.app);
    return this.report();
  }

  probe() {
    const result = this.get(health);
    if (!result) {
      const summary = "No response · server " + this.state;
      this.lastProbe = { line: summary, summary };
      return summary;
    }
    const notes = [
      this.app.warnings.length && this.app.warnings.length + " warn",
      this.app.errors.length && this.app.errors.length + " err",
    ].filter(Boolean);
    const status = result.status === 200 ? "ready" : "degraded";
    const summary = result.status + " " + status + (notes.length ? " · " + notes.join(" · ") : "");
    const line = result.status + " " + result.body;
    this.lastProbe = { line, summary };
    return line;
  }

  /** @param {string} name */
  control(name) {
    switch (name) {
      case "server":
        this.detail = this.detail === "server" ? "" : "server";
        return this.detail
          ? [
              "Server " + this.state,
              ...(this.state === "running" ? [] : this.app.logs),
              "Routes",
              this.endpoints(),
              "Recent requests",
              this.recent(),
            ].join("\n")
          : "";
      case "results":
        this.detail = this.detail === "results" || this.detail === "test" ? "" : "results";
        return this.detail ? this.panel() : "";
      case "test":
        this.check();
        this.detail = "test";
        return this.panel();
      case "probe": {
        const line = this.probe();
        this.detail = "probe";
        return "GET /health\n" + line;
      }
      case "logs":
        this.detail = this.detail === "logs" ? "" : "logs";
        return this.detail ? this.panel() : "";
      case "close":
        this.detail = "";
        return "";
      default:
        throw new Error("Unknown Afterglow action " + name);
    }
  }

  // [LAW:one-source-of-truth] Detail rows displayed inside Candybar derive
  // directly from the open reading's live state, never from a terminal log.
  panel() {
    let raw = "";
    switch (this.detail) {
      case "server":
        raw = [
          "Server " + this.state,
          ...(this.state === "running" ? [] : this.app.logs),
          "Routes  " + this.app.routes.map((path) => "GET " + path).join(" · "),
          "Recent  " +
            (this.access.length
              ? this.access
                  .slice(-4)
                  .map(({ line, count }) => (count === 1 ? line : line + " × " + count))
                  .join(" · ")
              : "No requests yet."),
        ].join("\n");
        break;
      case "logs":
        raw = "startup.log\n" + this.app.logs.join("\n");
        break;
      case "results":
        raw = "Latest test results\n" + this.report();
        break;
      case "test":
        raw = "Test · index.html\n" + this.report();
        break;
      case "probe":
        raw = this.lastProbe ? "GET /health  " + this.lastProbe.summary : "";
        break;
    }
    return plainPanel(raw);
  }

  snapshot() {
    const passed = this.results.filter((test) => test.passed).length;
    return {
      state: this.state,
      detail: this.detail,
      panel: this.panel(),
      warnings: this.app.warnings.length,
      errors: this.app.errors.length,
      status: this.status,
      probes: this.probes,
      failures: this.failures,
      passed,
      failed: this.results.length - passed,
    };
  }
}

// [LAW:single-enforcer] The browser and the standalone supervisor agree
// on which actions replace the process. Each supplies its saved files.
export const projectActions = ["server", "start", "restart", "stop", "probe", "logs", "results", "test", "close"];

/** @param {Service} service @param {string} name @param {() => Service} boot */
export function operate(service, name, boot) {
  const running = service.state === "running";
  if (name === "start" || name === "restart") {
    if (running !== (name === "restart")) throw new Error("Server is " + service.state);
    const next = boot();
    if (next.state === "failed") next.detail = "logs";
    return { service: next, refresh: true, output: next.app.logs.join("\n") };
  }
  if (name === "stop") {
    if (!running) throw new Error("Server is " + service.state);
    service.state = "stopped";
    service.detail = "";
    return { service, refresh: true, output: "Server stopped" };
  }
  return { service, refresh: false, output: service.control(name) };
}
