// Run with Node 20.19+ from the unzipped kit. No dependencies required.
import { createServer } from "node:http";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { Service, pollMs } from "./app.mjs";

const file = (name) => new URL(name, import.meta.url);
const read = (name) => readFileSync(file(name), "utf8");
const service = new Service(read("index.html"), read("poster.css"));
function publish() {
  writeFileSync(file("service.tmp"), JSON.stringify(service.snapshot()) + "\n");
  renameSync(file("service.tmp"), file("service.json"));
}
for (const line of service.app.logs) console.log(line);
for (const test of service.results) console.log(test.passed ? "PASS" : "FAIL", test.name);
if (service.state === "running") {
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
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No listening address");
    console.log("Open http://127.0.0.1:" + address.port);
    publish();
  });
  const timer = setInterval(() => {
    service.get("/health");
    publish();
  }, pollMs);
  const stop = () => {
    clearInterval(timer);
    service.state = "stopped";
    publish();
    server.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} else {
  publish();
  process.exitCode = 1;
}
