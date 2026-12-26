// Run with Node 20.19+ from the unzipped kit. No dependencies required.
import { createHash } from "node:crypto";
import { once } from "node:events";
import { connect, createServer as controlServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { Service, operate, pollMs } from "./app.mjs";
import { pathname, posterStylesheet } from "./html.mjs";
import { savedProject } from "./projects.mjs";

const file = (name) => new URL(name, import.meta.url);
const read = (name) => readFileSync(file(name), "utf8");
// [LAW:one-source-of-truth] project.json names the project this kit was
// saved from, so a restart judges the page by that project's checks.
const boot = () =>
  new Service(savedProject(read("project.json")), read("index.html"), read("poster.css"));
// [LAW:one-source-of-truth] One supervisor per extracted project owns
// service.json. Starting a second one must not steal the first bar's clicks.
const kit = createHash("sha256")
  .update(import.meta.url)
  .digest("hex")
  .slice(0, 20);
const socket = join(tmpdir(), "afterglow-" + kit + ".sock");
function publish(active = true) {
  writeFileSync(
    file("service.tmp"),
    JSON.stringify({ ...service.snapshot(), socket: active ? socket : undefined }) + "\n",
  );
  renameSync(file("service.tmp"), file("service.json"));
}
const server = createServer((req, res) => {
  const location = req.url ?? "/";
  const path = pathname(location);
  const result = service.get(location);
  if (!result) {
    res.writeHead(503).end();
    return;
  }
  const mime = path === "/health" ? "application/json" : path === posterStylesheet ? "text/css" : "text/html";
  res
    .writeHead(result.status, {
      "Content-Type": mime + "; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
    })
    .end(result.body);
  if (path === "/health" || service.detail === "server") publish();
});
let port = 0;
// [LAW:effects-at-boundaries] A boot is successful once HTTP is bound.
// Keep the supervisor and its log socket alive even if the port was taken.
async function listen(candidate) {
  if (candidate.state !== "running") {
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  } else if (!server.listening) {
    try {
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
    } catch (error) {
      return new Service(candidate.app.project, candidate.app.html, candidate.app.styles, String(error));
    }
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No listening address");
    port = address.port;
  }
  return candidate;
}
function announce() {
  console.log(service.app.logs.join("\n"));
  if (service.state === "running") console.log("Open http://127.0.0.1:" + port);
}

let service = await listen(boot());
async function command(name) {
  const result = operate(service, name, boot);
  service = result.refresh ? await listen(result.service) : result.service;
  // [LAW:single-enforcer] A bind failure on start/restart opens startup.log
  // inside Candybar, matching operate()'s failed-start rule.
  if (result.refresh && service.state === "failed") service.detail = "logs";
  publish();
  if (result.refresh && service.state !== "stopped") announce();
  else if (result.output) console.log(result.output);
}

// [LAW:no-ambient-temporal-coupling] A second control and shutdown both
// observe the outcome of a pending bind, including a failed start.
let pending = Promise.resolve();
const controls = controlServer({ allowHalfOpen: true }, (client) => {
  let name = "";
  client.setEncoding("utf8");
  client.on("data", (chunk) => (name += chunk));
  client.on("error", (error) => console.error("Control client:", error.message));
  client.on("end", () => {
    if (!name) {
      client.end();
      return;
    }
    pending = pending
      .then(() => command(name))
      .then(
        () => {
          client.end();
        },
        (error) => {
          client.end(String(error));
        },
      );
  });
});
async function claim() {
  controls.listen(socket);
  await once(controls, "listening");
}
try {
  await claim();
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) throw error;
  // A forced exit can leave a socket file behind. Only a refused
  // connection means that the name is stale.
  const probe = connect(socket);
  try {
    await once(probe, "connect");
    probe.end();
    throw new Error("Afterglow is already running for this project.");
  } catch (cause) {
    if (!(cause instanceof Error && "code" in cause && cause.code === "ECONNREFUSED")) throw cause;
    unlinkSync(socket);
    await claim();
  }
}
publish();
announce();
console.log(service.report());

const timer = setInterval(() => {
  if (service.get("/health")) publish();
}, pollMs);
const stop = async () => {
  clearInterval(timer);
  await new Promise((resolve) => controls.close(resolve));
  await pending;
  service.state = "stopped";
  service.detail = "";
  publish(false);
  if (server.listening) server.close();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
