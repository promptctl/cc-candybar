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
export function start(project, html, styles, failure = "", assets = {}) {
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
    ...Object.entries(assets).map(([name, body]) =>
      /** @type {const} */ (["/" + name, () => ({ status: 200, body })])),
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
    failure ? "INFO  Startup aborted" : "INFO  Listening · " + routes.join("  "),
  ];
  /** @param {string} location */
  const get = (location) => {
    const path = pathname(location);
    const handler = served.get(path === "/index.html" ? home : path);
    return handler ? handler() : { status: 404, body: page(project, "404", "That page doesn’t exist.") };
  };
  return { project, html, styles, assets, failure, routes, checks, logs, errors, warnings, get };
}

/** @param {ReturnType<typeof start>} app */
export function tests(app) {
  return [
    { name: "Server can start", passed: !app.failure },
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
  constructor(project, html, styles, failure = "", assets = {}) {
    this.app = start(project, html, styles, failure, assets);
    // [LAW:decomposition] Starter checks describe the visitor's work.
    // A missing ticket link cannot prevent an unrelated app from running.
    this.state = failure ? "failed" : "running";
    /** @type {"" | "server" | "tests"} */
    this.detail = "";
    this.testHeading = "Latest test results";
    this.lastHealth = "";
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
      try {
        this.lastHealth = response.status + "\n" + JSON.stringify(JSON.parse(response.body), null, 2);
      } catch {
        this.lastHealth = response.status + " " + response.body;
      }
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
    this.testHeading = "Test · index.html";
    return this.report();
  }

  probe() {
    const result = this.get(health);
    if (!result) {
      this.lastHealth = "";
      return "No response · server " + this.state;
    }
    return result.status + " " + result.body;
  }

  // [LAW:one-source-of-truth] Multiline views displayed by Candybar's
  // `textPanel` derive directly from the live service state.
  views() {
    return {
      server: plainPanel(
        [
          "Server " + this.state,
          ...(this.state === "running" ? [] : this.app.logs),
          "Routes",
          this.endpoints(),
          "Recent requests",
          this.recent(),
        ].join("\n"),
      ),
      logs: plainPanel("startup.log\n" + this.app.logs.join("\n")),
      tests: plainPanel(this.testHeading + "\n" + this.report()),
      health: plainPanel(
        "GET /health\n" +
          (this.state === "running" && this.lastHealth
            ? this.lastHealth
            : "No response · server " + this.state),
      ),
    };
  }

  /** @param {string} name */
  control(name) {
    switch (name) {
      case "server":
        this.detail = this.detail === "server" ? "" : "server";
        return this.detail ? this.views().server : "";
      case "results":
        this.detail = this.detail === "tests" ? "" : "tests";
        this.testHeading = "Latest test results";
        return this.detail ? this.views().tests : "";
      case "test":
        this.detail = "tests";
        return "Test · index.html\n" + this.check();
      case "probe":
        return "GET /health\n" + this.probe();
      case "logs":
        return this.views().logs;
      default:
        throw new Error("Unknown Afterglow action " + name);
    }
  }

  snapshot() {
    const passed = this.results.filter((test) => test.passed).length;
    return {
      state: this.state,
      detail: this.detail,
      warnings: this.app.warnings.length,
      errors: this.app.errors.length,
      status: this.status,
      probes: this.probes,
      failures: this.failures,
      passed,
      failed: this.results.length - passed,
      views: this.views(),
    };
  }
}

// [LAW:single-enforcer] The browser and the standalone supervisor agree
// on which actions replace the process. Each supplies its saved files.
export const projectActions = ["server", "start", "restart", "stop", "probe", "logs", "results", "test"];

/** @param {Service} service @param {string} name @param {() => Service} boot */
export function operate(service, name, boot) {
  const running = service.state === "running";
  if (name === "start" || name === "restart") {
    if (running !== (name === "restart")) throw new Error("Server is " + service.state);
    const next = boot();
    return { service: next, refresh: true, output: next.app.logs.join("\n") };
  }
  if (name === "stop") {
    if (!running) throw new Error("Server is " + service.state);
    service.state = "stopped";
    service.detail = "";
    service.lastHealth = "";
    return { service, refresh: true, output: "Server stopped" };
  }
  return { service, refresh: false, output: service.control(name) };
}
