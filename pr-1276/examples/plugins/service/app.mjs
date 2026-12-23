import { parse, pathname, posterStylesheet as css, route } from "./html.mjs";
export { route };

const home = "/";
const health = "/health";

/** @typedef {import("./projects.mjs").Project} Project @typedef {import("./projects.mjs").Page} Page */

const page = (project, title, message) =>
  "<!doctype html><title>" +
  title +
  '</title><link rel="stylesheet" href="' +
  css +
  '"><main><small>' +
  project +
  "</small><h1>" +
  title +
  "</h1><p>" +
  message +
  '</p><a href="/">← Home</a></main>';

// [LAW:parse-dont-validate] Parse the served document once into the
// elements a project's review reads. Script, style and template content is
// never shown, so it is no element's text; style text is the page's styles.
/** @param {string} html @returns {Page} */
function read(html) {
  /** @type {Page["elements"]} */
  const elements = [];
  let styles = "";
  /** @returns {string} */
  function visit(node, inside) {
    if (node.nodeName === "#text") return node.value;
    if (!node.childNodes) return "";
    if (node.tagName === "style") styles += node.childNodes.map((child) => child.value ?? "").join("");
    if (["script", "style", "template"].includes(node.tagName)) return "";
    const attrs = Object.fromEntries((node.attrs ?? []).map((a) => [a.name, a.value]));
    const here = node.tagName ? [...inside, node.tagName, ...(attrs.id ? ["#" + attrs.id] : [])] : inside;
    const element = node.tagName ? { tag: node.tagName, attrs, text: "", inside } : undefined;
    if (element) elements.push(element);
    const text = node.childNodes.map((child) => visit(child, here)).join("").replace(/\s+/g, " ").trim();
    if (element) element.text = text;
    return text;
  }
  visit(parse(html, { scriptingEnabled: false }), []);
  return { elements, styles };
}

/** @param {Project} project @param {string} html @param {string} styles */
export function start(project, html, styles, failure = "") {
  const review = project.review(read(html));
  const errors = html.trim() ? [...review.errors] : ["Empty homepage"];
  const { warnings, checks } = review;
  if (failure) errors.push(failure);
  // [LAW:one-source-of-truth] Both the in-tab host and Node serve these
  // routes: the page, its stylesheet, the project's own pages and /health.
  const routes = [home, css, ...Object.keys(project.pages), health];
  const logs = [
    ...warnings.map((line) => "WARN  " + line),
    ...errors.map((line) => "ERROR " + line),
    errors.length ? "INFO  Startup aborted" : "INFO  Listening · " + routes.join("  "),
  ];
  function get(location) {
    const path = pathname(location);
    if (path === home) return { status: 200, body: html };
    if (path === css) return { status: 200, body: styles };
    const own = Object.hasOwn(project.pages, path) ? project.pages[path] : undefined;
    if (own) return { status: 200, body: page(project.title, own.title, own.message) };
    if (path === health) {
      const ok = warnings.length === 0 && errors.length === 0;
      return {
        status: ok ? 200 : 503,
        body: JSON.stringify({ status: ok ? "ready" : "degraded", warnings, errors }),
      };
    }
    return { status: 404, body: page(project.title, "404", "That page doesn’t exist.") };
  }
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

// [LAW:decomposition] Only an actual request advances the counters. A new
// process owns its own log and probe history. Stopping leaves evidence intact.
export class Service {
  /** @param {Project} project @param {string} html @param {string} styles */
  constructor(project, html, styles, failure = "") {
    this.app = start(project, html, styles, failure);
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
    return { service, refresh: true, output: "Server stopped" };
  }
  return { service, refresh: false, output: service.control(name) };
}
