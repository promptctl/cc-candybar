import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

// [LAW:no-ambient-temporal-coupling] Wait for the page's result in real time.
// A virtual-time budget can expire before Rapier's asynchronous WASM startup.
export async function browserResult(chrome, page, profile, viewport) {
  const browser = spawn(chrome, [
    "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run",
    "--no-default-browser-check", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "", failure, socket;
  browser.stderr.on("data", (chunk) => { stderr += chunk; });
  browser.on("error", (error) => { failure = error; });
  const closed = new Promise((resolve) => browser.once("close", resolve));
  const deadline = Date.now() + 45000;
  async function until(read, description) {
    while (Date.now() < deadline) {
      if (failure) throw failure;
      if (browser.exitCode !== null || browser.signalCode !== null)
        throw Error("Chrome exited before " + description + ": " + stderr.slice(-1000));
      const value = await read();
      if (value) return value;
      await delay(20);
    }
    throw Error("Timed out waiting for " + description + ": " + stderr.slice(-1000));
  }
  async function bounded(promise, description) {
    const timer = new AbortController();
    try {
      return await Promise.race([
        promise,
        delay(Math.max(1, deadline - Date.now()), undefined, { signal: timer.signal })
          .then(() => { throw Error("Timed out waiting for " + description); }),
      ]);
    } finally {
      timer.abort();
    }
  }
  try {
    const endpoint = await until(() => stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1], "Chrome");
    const tabs = await (await fetch("http://" + new URL(endpoint).host + "/json/list")).json();
    const tab = tabs.find((entry) => entry.type === "page");
    if (!tab) throw Error("Chrome has no page target");
    socket = new globalThis.WebSocket(tab.webSocketDebuggerUrl);
    await bounded(new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    }), "the Chrome connection");
    let serial = 0;
    const pending = new Map(), loaded = new Set();
    socket.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === "Page.lifecycleEvent" && message.params.name === "load")
        loaded.add(message.params.loaderId);
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(Error(message.error.message));
      else request.resolve(message.result);
    });
    const send = (method, params = {}) => bounded(new Promise((resolve, reject) => {
      const id = ++serial;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    }), method);
    await send("Page.enable");
    await send("Page.setLifecycleEventsEnabled", { enabled: true });
    if (viewport)
      await send("Emulation.setDeviceMetricsOverride", {
        ...viewport, deviceScaleFactor: 1, mobile: false,
      });
    const navigation = await send("Page.navigate", { url: pathToFileURL(page).href });
    if (navigation.errorText) throw Error(navigation.errorText);
    await until(() => loaded.has(navigation.loaderId), "the test page to load");
    const result = await send("Runtime.evaluate", {
      expression: `new Promise(resolve => {
        const result = document.querySelector('#result');
        if (!result) throw Error('Missing test result');
        const check = () => { if (result.textContent !== 'pending') resolve(result.textContent); };
        new MutationObserver(check).observe(result, { childList: true, characterData: true, subtree: true });
        check();
      })`,
      awaitPromise: true, returnByValue: true,
    });
    if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  } finally {
    socket?.close();
    if (browser.exitCode === null && browser.signalCode === null) browser.kill();
    const force = setTimeout(() => browser.kill("SIGKILL"), 3000);
    try { await closed; } finally { clearTimeout(force); }
  }
}
