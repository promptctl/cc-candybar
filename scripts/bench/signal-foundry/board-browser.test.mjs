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
  skip: chrome ? false : "Chrome is unavailable", timeout: 60000,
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
  let displayed = 0, holdPicture = false;
  let aimWaiter, aimReply, aimId = 0;
  const server = createServer((req, res) => {
    if (req.url === "/effect") {
      void receiveEffect(req, res, (effect) =>
        events.push({ kind: "effectReceipt", ms: performance.now(), ...effect }));
      return;
    }
    if (req.url === "/aim") {
      if (req.method === "GET") { aimWaiter = res; return; }
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => { aimReply = JSON.parse(body); res.end("ok"); });
      return;
    }
    if (req.url === "/events") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const batch = JSON.parse(body);
        events.push(...batch);
        for (const e of batch) if (e.kind === "submit" && !holdPicture) displayed = e.scene;
        res.end("ok");
      });
      return;
    }
    const value = {
      "/": html, "/board.js": output.contents,
      "/clock": String(performance.now()), "/ready": "yes", "/cold": "yes",
      "/displayed": String(displayed), "/duration": "300000",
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
    const evaluate = async (expression) => {
      const result = await send("Runtime.evaluate", { expression, returnByValue: true });
      assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    async function aim() {
      const waiter = await until(() => aimWaiter, "browser aim poll");
      aimWaiter = undefined;
      aimReply = undefined;
      const id = ++aimId;
      waiter.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      waiter.end(JSON.stringify({ id }));
      const reply = await until(() => aimReply, "browser aim reply");
      assert.equal(reply.id, id);
      assert.ok(reply.targets?.scene > 0);
      return reply.targets;
    }
    // Wait for the first scheduled board reset before exercising a held gesture.
    const targets = await until(() => {
      const dispatch = events.findLast((e) => e.kind === "dispatch");
      return dispatch && events.findLast((e) => e.kind === "targets" &&
        e.ms >= dispatch.ms && e.routes.length);
    }, "completed Foundry picture after the first dispatch");
    // The target-change event names routes but their ink can keep moving.
    // Hold acknowledgement and aim at the actual completed picture.
    holdPicture = true;
    await until(() => aimWaiter, "initial aim request");
    const firstAim = await aim();
    const target = firstAim.routes.find((r) => r.id === targets.selected);
    assert.ok(target);
    assert.equal(firstAim.selected, target.id);
    const rect = await evaluate('(() => { const r = document.querySelector("#art").getBoundingClientRect(); return {x:r.left,y:r.top}; })()');
    const point = { x: rect.x + target.x, y: rect.y + target.y };
    const painted = await evaluate('(() => { const c = document.querySelector("#art"); const p = c.getContext("2d").getImageData(0,0,552,312).data; return p.some((v,i) => i % 4 !== 3 && v > 80); })()');
    assert.equal(painted, true, "actual Foundry artwork was painted");
  await evaluate(`(() => {
    window.captureEvents = [];
    const c = document.querySelector("#art");
    for (const type of ["pointerdown", "gotpointercapture", "lostpointercapture", "pointerup"])
      c.addEventListener(type, e => { window.captureEvents.push(type); window.pointerId = e.pointerId; });
  })()`);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  // Losing capture cancels the held route. A subsequent release cannot dispatch it.
  await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, x: point.x + 1, y: point.y });
  await evaluate('document.querySelector("#art").releasePointerCapture(window.pointerId); true');
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, ...point });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
  assert.ok((await evaluate('window.captureEvents')).includes("lostpointercapture"));
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
  // Release over the workload. The Foundry owns this captured gesture.
  const across = { x: rect.x + 553, y: point.y };
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", button: "left", buttons: 1, ...across });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...across });
  holdPicture = false;
  await until(() => events.some(e => e.kind === "external" && e.routeId === target.id),
    "completed captured dispatch");
  const captureEvents = await evaluate('window.captureEvents');
  const accepted = events.findLast((e) =>
      e.kind === "accept" && e.routeId === target.id &&
    events.some((x) => x.kind === "external" && x.input === e.input && x.routeId === target.id));
  assert.ok(accepted, JSON.stringify({ captureEvents, target, events: events.filter((e) =>
    ["input", "accept", "external", "effectReceipt", "externalFailure", "targets"].includes(e.kind)) }));
    assert.equal(accepted.routeId, target.id);
  assert.ok(events.some((e) => e.kind === "input" && e.eventType === "pointerup" &&
    e.surface === "foundry" && e.cssX === 553 && e.input === accepted.input),
    "the captured Foundry receives its release over the workload");
    assert.ok(events.some((e) => e.kind === "effectReceipt" &&
      e.input === accepted.input && e.routeId === target.id));
  assert.equal(events.filter((e) => e.kind === "effectReceipt").length, 1,
    "capture loss did not dispatch a route");
  const laterAim = await aim();
  assert.ok(laterAim.scene > firstAim.scene, "aim replies follow the displayed scene");
  assert.notEqual(laterAim.selected, firstAim.selected, "aim follows the dispatched route");
    // Use the same ink coordinates as the OS driver, including the second
    // placement. Empty cell space deliberately does not accept a press.
    const workload = { x: rect.x + 552 + 37, y: rect.y + 17 };
    const otherWorkload = { x: rect.x + 552 + 101, y: rect.y + 17 };
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...otherWorkload });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...workload });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...workload });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...workload });
    await until(() => ["pointermove", "pointerdown", "pointerup"].every((type) =>
      events.some((e) => e.kind === "input" && e.surface === "workload" && e.eventType === type &&
        events.some((a) => a.kind === "accept" && a.input === e.input))),
      "scripted workload ink did not accept pointer input");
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
      await new Promise((resolve) => browser.once("exit", resolve));
      browser.stderr.destroy();
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
