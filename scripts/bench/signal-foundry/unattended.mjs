// [LAW:effects-at-boundaries] Page-local input and canvas readback never
// acquire a desktop window, system event stream, or screen recorder.
import { chromium, webkit } from "playwright-core";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import {
  boardServer,
  bundleInstalledBoard,
  firstPictureGate,
  linesOfMemory,
  now,
  sequence,
} from "./workload.mjs";
import { canvasReport } from "./canvas-report.mjs";
import { observeCanvas } from "./canvas-reader.mjs";

async function run(engine, out, smoke) {
  const duration = smoke ? 8000 : 300000;
  mkdirSync(out);
  const scratch = mkdtempSync(join(tmpdir(), "foundry-canvas-"));
  const events = [];
  const record = (e) => events.push(e);
  const done = Promise.withResolvers();
  const stop = (reason) => done.resolve(reason);
  let displayed = 0,
    offset,
    page,
    origin,
    host,
    memoryTimer,
    timeout,
    memory;
  const lifetime = new AbortController();
  const gate = firstPictureGate((_, actions) => drive(actions, now(), false));
  function fromPage(e) {
    record(e);
    if (e.kind === "open") offset = e.offsetMs;
    if (e.kind === "active" || e.kind === "interrupt")
      console.log("active", e.phase ?? "start", Math.round(e.ms));
    gate.observe(e);
    if (e.kind === "active") {
      clearTimeout(timeout);
      timeout = setTimeout(() => stop("active timeout"), duration + 15000);
      void drive(sequence(duration), e.ms, true);
    }
    if (e.kind === "release") stop();
  }
  const { server, target } = boardServer(scratch, duration, {
    ready: () => true,
    displayed: () => displayed,
    gate,
    record,
    fromPage,
    stop,
  });
  let pointer;
  async function drive(actions, start, live) {
    try {
      for (const action of actions) {
        const targetMs = start + action.at;
        await wait(Math.max(0, targetMs - now()), undefined, { signal: lifetime.signal });
        // Keep the original schedule even if the browser is busy after
        // refitting. Report the delay from that schedule in the trace.
        const point = await target(action, live, 10000);
        const { kind, delta } = action;
        // A scoped mouse must travel before pressing at another point.
        // Account for that actual move separately from the scheduled press.
        if (kind === "press" && (pointer?.cssX !== point.cssX || pointer.cssY !== point.cssY)) {
          record({
            kind: "command",
            inputKind: "move",
            live,
            targetMs,
            ms: now(),
            travel: true,
            ...point,
          });
          await page.mouse.move(origin.x + point.cssX, origin.y + point.cssY);
          pointer = point;
        }
        record({ kind: "command", inputKind: kind, live, targetMs, ms: now(), ...point });
        if (kind === "key") await page.keyboard.down("Enter");
        else if (kind === "keyUp") await page.keyboard.up("Enter");
        else if (kind === "wheel") await page.mouse.wheel(0, -delta);
        else if (kind === "up") await page.mouse.up();
        else if (kind === "press") await page.mouse.down();
        else {
          await page.mouse.move(origin.x + point.cssX, origin.y + point.cssY);
          pointer = point;
        }
      }
    } catch (error) {
      stop(String(error));
    }
  }
  const manifest = {
    revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    engine,
    duration,
    smoke,
    os: process.platform + " " + release(),
    cpu: cpus()[0]?.model,
    viewport: { width: 1210, height: 700 },
    deviceScaleFactor: 2,
  };
  async function sampleMemory(pid) {
    const { stdout } = await promisify(execFile)("/bin/ps", ["-axo", "pid=,ppid=,rss="]);
    record({ kind: "processMemory", ms: now(), processes: linesOfMemory(stdout, pid) });
  }
  let failure;
  try {
    manifest.installed = bundleInstalledBoard(scratch);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("no benchmark port");
    const type = engine === "chrome" ? chromium : webkit;
    host = await type.launchServer(
      engine === "chrome" ? { headless: true, channel: "chrome" } : { headless: true },
    );
    const browser = await type.connect(host.wsEndpoint());
    browser.on("disconnected", () => stop("browser disconnected"));
    manifest.browser = browser.version();
    const stats = () => {
      memory = sampleMemory(host.process().pid).catch((error) => stop(String(error)));
    };
    stats();
    memoryTimer = setInterval(stats, 5000);
    page = await browser.newPage({
      viewport: manifest.viewport,
      deviceScaleFactor: manifest.deviceScaleFactor,
    });
    page.on("pageerror", (error) => stop(String(error)));
    page.on("crash", () => stop("page crashed"));
    await page.exposeFunction("canvasSample", ({ scene, changed, end, readMs }) => {
      record({ kind: "canvas", scene, changed, ms: end + offset, readMs });
      displayed = scene;
    });
    await page.goto("http://127.0.0.1:" + address.port);
    origin = await page.locator("#art").boundingBox();
    await page.evaluate(observeCanvas);
    timeout = setTimeout(() => stop("host timeout"), 20000);
    gate.observe({ kind: "locator" });
    failure = await done.promise;
  } catch (error) {
    failure = String(error);
  } finally {
    lifetime.abort();
    clearTimeout(timeout);
    clearInterval(memoryTimer);
    await memory;
    await host?.close();
    server.close();
    server.closeAllConnections();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
  if (failure) record({ kind: "error", reason: failure, ms: now() });
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(out, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const report = canvasReport(events, manifest);
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        engine,
        out,
        status: report.status,
        minimum: report.overall.minimum,
        inputs: report.inputs,
        missing: report.missing,
        failures: report.failures,
      },
      null,
      2,
    ),
  );
  setExitStatus(report);
}

function setExitStatus(report) {
  if (report.status === "incomplete" || report.status === "fail") process.exitCode = 1;
}

const [engine, output, flag, ...extra] = process.argv.slice(2);
if (!output || extra.length) throw Error("expected a new output directory");
if (engine === "replay" && !flag) {
  const manifest = JSON.parse(readFileSync(join(output, "manifest.json"), "utf8"));
  const rows = readFileSync(join(output, "events.jsonl"), "utf8").trim().split("\n").filter(Boolean);
  const report = canvasReport(
    rows.map((line) => JSON.parse(line)),
    manifest,
  );
  console.log(JSON.stringify(report, null, 2));
  setExitStatus(report);
} else {
  if (!["webkit", "chrome", "both"].includes(engine ?? "") || (flag && flag !== "--smoke"))
    throw Error(
      "usage: node unattended.mjs both|webkit|chrome NEW_DIRECTORY [--smoke] or replay CAPTURE",
    );
  if (engine === "both") {
    mkdirSync(output);
    for (const name of ["webkit", "chrome"]) await run(name, resolve(output, name), !!flag);
  } else await run(engine, resolve(output), !!flag);
}
