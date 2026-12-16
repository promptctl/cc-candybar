import { parse } from "./html.mjs";

// [LAW:one-source-of-truth] Both the in-tab host and Node serve these routes.
// The browser supplies the same index.html that goes into the downloadable kit.
const tickets = "/tickets";
const home = "/";
const css = "/poster.css";
const health = "/health";
export const routes = [home, css, tickets, health];

const page = (title, message) =>
  "<!doctype html><title>" +
  title +
  '</title><link rel="stylesheet" href="' +
  css +
  '"><main><small>Afterglow</small><h1>' +
  title +
  "</h1><p>" +
  message +
  '</p><a href="/">← Home</a></main>';

// [LAW:one-source-of-truth] Preserve the full location for the preview.
// The service selects its response by pathname.
export function route(href, from = home) {
  const origin = "https://afterglow.local";
  const base = from.startsWith("/") ? new URL(from, origin) : origin;
  if (!URL.canParse(href, base)) return href;
  const url = new URL(href, base);
  return url.origin === origin ? url.pathname + url.search + url.hash : href;
}

export const pathname = (location) => location.split(/[?#]/, 1)[0];

// [LAW:parse-dont-validate] Read real anchors, including nested labels, from
// the served document. Comments, examples and data-href are not destinations.
function inspect(html) {
  const links = [];
  let heading = false;
  function visit(node) {
    if (node.nodeName === "#text") return node.value;
    if (!node.childNodes || ["script", "style", "template"].includes(node.tagName)) return "";
    const label = node.childNodes.map(visit).join("").trim();
    if (node.tagName === "h1" && label) heading = true;
    if (node.tagName === "a") {
      const attr = (name) => node.attrs.find((a) => a.name === name)?.value;
      links.push({ label, id: attr("id"), href: attr("href") });
    }
    return label;
  }
  visit(parse(html, { scriptingEnabled: false }));
  const ticket =
    links.find((a) => a.id === "box-office") ??
    links.find((a) => /tickets?/i.test(a.label)) ??
    (links.length === 1 ? links[0] : undefined);
  const href = ticket?.href && route(ticket.href);
  const warnings = [];
  const errors = [];
  if (!heading) warnings.push("Missing event heading");
  if (!html.trim()) errors.push("Empty homepage");
  else if (!href) errors.push("Missing ticket link");
  else if (pathname(href) !== tickets) warnings.push("Ticket link points to an unavailable page (" + href + ")");
  return { heading, href, warnings, errors };
}

/** @param {string} html @param {string} styles */
export function start(html, styles, failure = "") {
  const { errors, warnings, href, heading } = inspect(html);
  if (failure) errors.push(failure);
  const logs = [
    ...warnings.map((line) => "WARN  " + line),
    ...errors.map((line) => "ERROR " + line),
    errors.length ? "INFO  Startup aborted" : "INFO  Listening · " + routes.join("  "),
  ];
  function get(location) {
    const path = pathname(location);
    if (path === home) return { status: 200, body: html };
    if (path === css) return { status: 200, body: styles };
    if (path === tickets)
      return { status: 200, body: page("Tickets", "Box office open · General admission") };
    if (path === health) {
      const ok = warnings.length === 0 && errors.length === 0;
      return {
        status: ok ? 200 : 503,
        body: JSON.stringify({ status: ok ? "ready" : "degraded", warnings, errors }),
      };
    }
    return { status: 404, body: page("404", "That page doesn’t exist.") };
  }
  return { html, styles, href, heading, logs, errors, warnings, get };
}

/** @param {ReturnType<typeof start>} app */
export function tests(app) {
  return [
    { name: "Server can start", passed: !app.errors.length },
    { name: "Homepage names the event", passed: app.heading },
    {
      name: "Ticket link opens the box office",
      passed: !!app.href && pathname(app.href) === tickets && app.get(app.href).status === 200,
    },
    { name: "GET /health returns 200", passed: app.get(health).status === 200 },
  ];
}

export const pollMs = 2000;

// [LAW:decomposition] Only an actual request advances the counters. A new
// process owns its own log and probe history. Stopping leaves evidence intact.
export class Service {
  /** @param {string} html @param {string} styles */
  constructor(html, styles, failure = "") {
    this.app = start(html, styles, failure);
    this.state = this.app.errors.length ? "failed" : "running";
    this.detail = "";
    this.results = tests(this.app);
    this.probes = 0;
    this.failures = 0;
    this.status = 0;
    /** @type {string[]} */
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
    this.access = [...this.access.slice(-11), "GET " + location.split("#", 1)[0] + " → " + response.status];
    return response;
  }

  recent() {
    return this.access.join("\n") || "No requests yet.";
  }

  endpoints() {
    return routes.map((path) => "GET " + path).join("\n");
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
