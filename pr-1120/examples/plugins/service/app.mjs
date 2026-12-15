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

// This project's landing page has one ticket link. Ignore comments and style
// contents when inspecting it so an old, commented-out link cannot pass.
function inspect(html) {
  const markup = html.replace(/<!--[\s\S]*?-->|<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  const link = /<a\s[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(markup);
  const href = link?.[1] ?? link?.[2] ?? link?.[3];
  const warnings = [];
  const errors = [];
  if (!/<h1\b[^>]*>\s*\S+?[^<]*<\/h1>/i.test(markup)) warnings.push("Missing event heading");
  if (!markup.trim()) errors.push("Empty homepage");
  else if (!href) errors.push("Missing ticket link");
  else if (href !== tickets) warnings.push("Ticket link points to an unavailable page (" + href + ")");
  return { href, warnings, errors };
}

/** @param {string} html @param {string} styles */
export function start(html, styles) {
  const { errors, warnings, href } = inspect(html);
  const logs = [
    ...warnings.map((line) => "WARN  " + line),
    ...errors.map((line) => "ERROR " + line),
    errors.length ? "INFO  Startup aborted" : "INFO  Listening · " + routes.join("  "),
  ];
  function get(path) {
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
  return { html, href, logs, errors, warnings, get };
}

/** @param {ReturnType<typeof start>} app */
export function tests(app) {
  const html = app.get(home).body;
  return [
    { name: "Server can start", passed: !app.errors.length },
    { name: "Homepage names the event", passed: /<h1\b[^>]*>[^<]+<\/h1>/i.test(html) },
    {
      name: "Ticket link opens the box office",
      passed: app.href === tickets && app.get(app.href).status === 200,
    },
    { name: "GET /health returns 200", passed: app.get(health).status === 200 },
  ];
}

export const pollMs = 2000;

// [LAW:decomposition] Only an actual request advances the counters. A new
// process owns its own log and probe history. Stopping leaves evidence intact.
export class Service {
  /** @param {string} html @param {string} styles */
  constructor(html, styles) {
    this.app = start(html, styles);
    this.state = this.app.errors.length ? "failed" : "running";
    this.results = tests(this.app);
    this.probes = 0;
    this.failures = 0;
    this.status = 0;
    /** @type {string[]} */
    this.access = [];
    if (this.state === "running") this.get(health);
  }

  /** @param {string} path */
  get(path) {
    if (this.state !== "running") return null;
    const response = this.app.get(path);
    if (path === health) {
      this.status = response.status;
      this.probes++;
      if (response.status !== 200) this.failures++;
    }
    this.access = [...this.access.slice(-11), "GET " + path + " → " + response.status];
    return response;
  }

  snapshot() {
    const passed = this.results.filter((test) => test.passed).length;
    return {
      state: this.state,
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
