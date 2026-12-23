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

/**
 * The saved files a project's server reads: its page, its stylesheet and
 * the scripts the project serves.
 * @typedef {Record<string, string>} Files
 * @typedef {"text/html" | "text/css" | "text/javascript" | "application/json"} Type
 * @typedef {{ status: number, type: Type, body: string }} Response
 */

/** @param {Files} files @param {string} name */
function saved(files, name) {
  const text = files[name];
  if (text === undefined) throw new Error("The project has no saved " + name + ".");
  return text;
}

/** @param {Project} project @param {Files} files */
export function start(project, files, failure = "") {
  const html = saved(files, "index.html");
  const styles = saved(files, "poster.css");
  const review = project.review(readPage(html));
  // [LAW:dataflow-not-control-flow] An empty homepage is one more startup
  // error beside the project's own.
  const errors = [...(html.trim() ? [] : ["Empty homepage"]), ...review.errors, ...(failure ? [failure] : [])];
  const { warnings, checks } = review;
  const healthy = warnings.length === 0 && errors.length === 0;
  /** @param {Type} type @param {string} body @returns {Response} */
  const ok = (type, body) => ({ status: 200, type, body });
  /** @param {string} title @param {string} message */
  const own = (title, message) => ok("text/html", page(project, title, message));
  // [LAW:one-source-of-truth] The one route table: get() serves from it,
  // with each route's type, and the Server control lists it, in the preview
  // and in Node alike.
  /** @type {Map<string, () => Response>} */
  const served = new Map([
    [home, () => ok("text/html", html)],
    [css, () => ok("text/css", styles)],
    ...project.scripts.map((name) => {
      const body = saved(files, name);
      return /** @type {const} */ (["/" + name, () => ok("text/javascript", body)]);
    }),
    ...Object.entries(project.pages).map(([path, { title, message }]) =>
      /** @type {const} */ ([path, () => own(title, message)])),
    [health, () => ({
      ...ok("application/json", JSON.stringify({ status: healthy ? "ready" : "degraded", warnings, errors })),
      status: healthy ? 200 : 503,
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
  /** @param {string} location @returns {Response} */
  const get = (location) =>
    (served.get(pathname(location)) ?? (() => ({ ...own("404", "That page doesn’t exist."), status: 404 })))();
  return { project, files, html, routes, checks, logs, errors, warnings, get };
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

// [LAW:decomposition] Only a request advances the counters, the health
// poll's included. A new process owns its own log and probe history.
// Stopping leaves evidence intact.
export class Service {
  /** @param {Project} project @param {Files} files */
  constructor(project, files, failure = "") {
    this.app = start(project, files, failure);
    this.state = this.app.errors.length ? "failed" : "running";
    this.detail = "";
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
    return result ? result.status + " " + result.body : "No response · server " + this.state;
  }

  /** @param {string} name */
  control(name) {
    switch (name) {
      case "server":
        this.detail = this.detail === "server" ? "" : "server";
        return [
          "Server " + this.state,
          ...(this.state === "running" ? [] : this.app.logs),
          "Routes",
          this.endpoints(),
          "Recent requests",
          this.recent(),
        ].join("\n");
      case "results":
        this.detail = this.detail === "tests" ? "" : "tests";
        return "Latest test results\n" + this.report();
      case "test":
        this.detail = "";
        return "Test · index.html\n" + this.check();
      case "probe":
        return "GET /health\n" + this.probe();
      case "logs":
        return "startup.log\n" + this.app.logs.join("\n");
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
    };
  }
}

// [LAW:one-source-of-truth] The actions the bar binds. operate() alone runs
// them, in the browser and the standalone supervisor, and decides which
// replace the process. Each caller supplies its saved files.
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
    return { service, refresh: true, output: "Server stopped" };
  }
  return { service, refresh: false, output: service.control(name) };
}
