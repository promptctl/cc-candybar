// Run with Node 20.19+ from the unzipped kit. No dependencies required.
import { createServer as controlServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { Service, operate, pollMs } from "./app.mjs";

const file = (name) => new URL(name, import.meta.url);
const read = (name) => readFileSync(file(name), "utf8");
const boot = () => new Service(read("index.html"), read("poster.css"));
let service = boot();
const socket = join(tmpdir(), "afterglow-" + process.pid + ".sock");
function publish(active = true) {
  writeFileSync(
    file("service.tmp"),
    JSON.stringify({ ...service.snapshot(), socket: active ? socket : undefined }) + "\n",
  );
  renameSync(file("service.tmp"), file("service.json"));
}
for (const line of service.app.logs) console.log(line);
console.log(service.report());
// [LAW:effects-at-boundaries] Process controls belong to a local supervisor
// that survives the application it monitors. HTTP only serves project routes.
const controls = controlServer({ allowHalfOpen: true }, (client) => {
  let name = "";
  client.setEncoding("utf8");
  client.on("data", (chunk) => (name += chunk));
  client.on("error", (error) => console.error("Control client:", error.message));
  client.on("end", () => {
    try {
      const result = operate(service, name, boot);
      service = result.service;
      console.log(result.output);
      if (result.refresh) syncListener();
      publish();
      client.end();
    } catch (error) {
      client.end(String(error));
    }
  });
});
controls.listen(socket, () => publish());
const server = createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0] ?? "/";
  const result = service.get(path);
  if (!result) {
    res.writeHead(503).end();
    return;
  }
  const mime = path === "/health" ? "application/json" : path === "/poster.css" ? "text/css" : "text/html";
  res
    .writeHead(result.status, {
      "Content-Type": mime + "; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'",
    })
    .end(result.body);
  if (path === "/health") publish();
});
let port = 0;
function syncListener() {
  if (service.state !== "running") {
    if (server.listening) server.close();
    return;
  }
  if (server.listening) return;
  server.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No listening address");
    port = address.port;
    console.log("Open http://127.0.0.1:" + port);
    publish();
  });
}
syncListener();
const timer = setInterval(() => {
  if (service.get("/health")) publish();
}, pollMs);
const stop = () => {
  clearInterval(timer);
  service.state = "stopped";
  publish(false);
  controls.close();
  if (server.listening) server.close();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
