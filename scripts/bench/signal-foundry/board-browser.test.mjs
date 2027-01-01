import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { receiveEffect } from "./effect.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const chrome = [
  process.env.CANDYMOTION_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((path) => path && existsSync(path));

async function until(predicate, message) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw Error(message);
}

test("the measured canvas dispatches the displayed Foundry route in a browser", {
  skip: chrome ? false : "Chrome is unavailable", timeout: 30000,
}, async () => {
  const bundle = await build({
    stdin: {
      contents: 'import { startMeasuredBoardHost } from "./packages/motion-v2/example/measured-board-host.ts"; void startMeasuredBoardHost();',
      resolveDir: root, loader: "ts",
    },
    bundle: true, format: "esm", platform: "browser", write: false,
  });
  const output = bundle.outputFiles?.[0];
  assert.ok(output);
  const html = readFileSync(join(root, "scripts/bench/signal-foundry/index.html"));
  const events = [];
  let displayed = 0;
  const server = createServer((req, res) => {
    if (req.url === "/effect") {
      void receiveEffect(req, res, (effect) =>
        events.push({ kind: "effectReceipt", ms: performance.now(), ...effect }));
      return;
    }
    if (req.url === "/events") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const batch = JSON.parse(body);
        events.push(...batch);
        for (const e of batch) if (e.kind === "submit") displayed = e.scene;
        res.end("ok");
      });
      return;
    }
    const value = {
      "/": html, "/board.js": output.contents,
      "/clock": String(performance.now()), "/ready": "yes", "/cold": "yes",
      "/displayed": String(displayed), "/duration": "10000",
    }[req.url];
    res.writeHead(value === undefined ? 404 : 200, {
      "content-type": req.url === "/board.js" ? "text/javascript" : "text/html",
    });
    res.end(value);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  assert.ok(chrome);
  const profile = mkdtempSync(join(tmpdir(), "foundry-measure-browser-"));
  let browser, socket;
  try {
    browser = spawn(chrome, [
      "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run",
      "--no-default-browser-check", "--remote-debugging-port=0",
      "--user-data-dir=" + profile, "http://127.0.0.1:" + address.port,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    browser.stderr.on("data", (chunk) => { stderr += chunk; });
    const endpoint = await until(() => stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1],
      "Chrome debugging endpoint");
    assert.ok(endpoint);
    const host = new URL(endpoint).host;
    const page = await until(async () => {
      const tabs = await (await fetch("http://" + host + "/json/list")).json();
      return tabs.find((tab) => tab.type === "page");
    }, "Chrome page");
    socket = new globalThis.WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    let serial = 0;
    const pending = new Map();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      const promise = pending.get(message.id);
      if (!promise) return;
      pending.delete(message.id);
      if (message.error) promise.reject(Error(message.error.message));
      else promise.resolve(message.result);
    });
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++serial;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) =>
      (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    const targets = await until(() => events.findLast((e) => e.kind === "targets" && e.routes.length),
      "completed Foundry picture");
    const target = targets.routes.find((r) => r.id === targets.selected);
    assert.ok(target);
    const rect = await evaluate('(() => { const r = document.querySelector("#art").getBoundingClientRect(); return {x:r.left,y:r.top}; })()');
    const point = { x: rect.x + target.x, y: rect.y + target.y };
    const painted = await evaluate('(() => { const c = document.querySelector("#art"); const p = c.getContext("2d").getImageData(0,0,552,312).data; return p.some((v,i) => i % 4 !== 3 && v > 80); })()');
    assert.equal(painted, true, "actual Foundry artwork was painted");
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
    const accepted = await until(() => events.findLast((e) =>
      e.kind === "accept" && e.routeId === target.id &&
      events.some((x) => x.kind === "external" && x.input === e.input && x.routeId === target.id)),
      "displayed route did not dispatch");
    assert.equal(accepted.routeId, target.id);
    assert.ok(events.some((e) => e.kind === "effectReceipt" &&
      e.input === accepted.input && e.routeId === target.id));
    const workload = { x: rect.x + 553, y: rect.y + 1 };
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...workload });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...workload });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...workload });
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await until(() => events.some((e) => e.kind === "input" && e.surface === "workload" &&
      e.inputKind === "key" && events.some((a) => a.kind === "accept" && a.input === e.input)),
      "fitted workload did not accept keyboard input");
    const restorable = await until(() => events.find((e) => e.kind === "viewRestored"),
      "secondary view did not recover");
    assert.ok(restorable);
  } finally {
    socket?.close();
    if (browser && browser.exitCode === null) {
      browser.kill();
      await new Promise((resolve) => browser.once("close", resolve));
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(profile, { recursive: true, force: true });
  }
});
