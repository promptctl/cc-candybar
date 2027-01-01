import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";

const chrome = [
  process.env.CANDYMOTION_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
].find((path) => path && existsSync(path));

test("browser controls retain focus, retire lost capture and translate moved canvases", {
  skip: chrome ? false : "Chrome is unavailable",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "foundry-browser-"));
  try {
    const here = fileURLToPath(new URL(".", import.meta.url));
    const bundle = (name) => buildSync({
      entryPoints: [join(here, "build", name + ".js")],
      bundle: true, format: "iife", globalName: name.replace("-", "_"), write: false,
    }).outputFiles[0].text;
    const page = join(dir, "test.html");
    writeFileSync(page, `<!doctype html><meta charset="utf-8">
<div id="queue"></div><canvas id="canvas" width="200" height="100" style="position:absolute;left:40px;top:80px;width:100px;height:50px"></canvas>
<pre id="result">pending</pre>
<script>${bundle("route-controls")}</script>
<script>${bundle("canvas-input")}</script>
<script>
try {
  const check = (value, message) => { if (!value) throw Error(message); };
  const queue = document.querySelector("#queue"), selected = [];
  const update = route_controls.routeControls(queue, id => selected.push(id));
  const route = {routeId:"a", badge:"A", destination:"North", bay:"1",
    selected:false, status:"waiting", colourSrgb:{r:1,g:0,b:0}};
  update([route]);
  const button = queue.firstChild;
  const styles = new MutationObserver(() => {});
  styles.observe(button.firstChild, { attributes: true, attributeFilter: ["style"] });
  update([route]);
  check(styles.takeRecords().length === 0, "unchanged swatch rewrote its style");
  styles.disconnect();
  button.focus();
  update([{...route, selected:true}]);
  check(document.activeElement === button && queue.firstChild === button, "wake replaced focused button");
  check(button.getAttribute("aria-pressed") === "true", "selection did not update");
  button.click();
  check(selected.join() === "a", "focused route no longer selects");
  update([{...route, status:"dispatched"}]);
  check(button.disabled, "dispatched route remains enabled");
  update([]);
  check(!button.isConnected, "retired route remains mounted");
  const canvas = document.querySelector("#canvas");
  canvas.setPointerCapture = () => {};
  let held = false, releases = 0, cancels = 0;
  canvas_input.bindCanvasPointers(canvas, {
    down() { held = true; return true; },
    up() { if (held) releases++; held = false; },
    cancel() { if (held) cancels++; held = false; },
  });
  const pointer = type => canvas.dispatchEvent(new PointerEvent(type, {pointerId:7}));
  pointer("pointerdown"); pointer("lostpointercapture"); pointer("pointerup");
  pointer("pointerdown"); pointer("pointerup");
  check(cancels === 1 && releases === 1, "lost capture released a stale gesture");
  const choices = canvas_input.pointerChoices();
  choices.begin(1, "A", "A");
  choices.begin(2, "B", "A");
  check(choices.end(1) === true && choices.end(2) === false, "pointers shared selection");
  canvas.style.left = "90px"; canvas.style.top = "130px";
  const point = canvas_input.displayedPoint(canvas, {x:40,y:80,scale:2}, {x:115,y:142.5});
  check(point.x === 65 && point.y === 92.5, "moved canvas missed its displayed mark");
  document.querySelector("#result").textContent = "passed";
} catch (error) { document.querySelector("#result").textContent = "failed " + error.message; }
</script>`);
    const html = execFileSync(chrome, [
      "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run",
      "--no-default-browser-check", "--user-data-dir=" + join(dir, "profile"),
      "--dump-dom", pathToFileURL(page).href,
    ], { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
    const result = html.match(/<pre id="result">([^<]*)<\/pre>/)?.[1];
    assert.equal(result, "passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the playable board restores both real canvas outputs and keeps dispatch usable", {
  skip: chrome ? false : "Chrome is unavailable",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "foundry-live-browser-"));
  try {
    const here = fileURLToPath(new URL(".", import.meta.url));
    const bundle = buildSync({
      entryPoints: [join(here, "build", "live-display.js")],
      bundle: true, format: "iife", platform: "browser", write: false,
    }).outputFiles[0].text;
    writeFileSync(join(dir, "app.js"), bundle);
    copyFileSync(join(here, "fixture", "study.css"), join(dir, "study.css"));
    const html = readFileSync(join(here, "fixture", "index.html"), "utf8")
      .replace("./app/study.css", "./study.css")
      .replace('<script type="module" src="./app/live-display.js"></script>', `
<pre id="result">pending</pre>
<script>
// Drive the application's frame callbacks on the same virtual clock as the
// test's waits. Headless virtual time can otherwise advance without a frame.
window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);
window.cancelAnimationFrame = id => clearTimeout(id);
</script><script src="./app.js"></script>
<script>
(async () => {
  const check = (value, message) => { if (!value) throw Error(message); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (predicate, message) => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return;
      await wait(20);
    }
    throw Error(message);
  };
  try {
    const el = id => document.getElementById(id);
    const painted = canvas => canvas.getContext("2d").getImageData(0, 0, 1, 1).data[3] !== 0;
    await until(() => !el("controls").disabled && painted(el("overview")) && painted(el("detail")), "initial canvases");
    const button = el("queue").querySelectorAll("button")[1];
    button.focus();
    await wait(80);
    check(document.activeElement === button, "animation removed keyboard focus");
    button.click();
    check(button.getAttribute("aria-pressed") === "true", "selection failed");
    el("dispatch").click();
    await until(() => el("tray-list").children.length === 1, "dispatch did not reach tray");
    const a = el("overview"), b = el("detail");
    const paints = canvas => {
      const ctx = canvas.getContext("2d"), original = ctx.clearRect.bind(ctx);
      let count = 0;
      ctx.clearRect = (...args) => { count++; return original(...args); };
      return () => count;
    };
    const overviewPaints = paints(a), detailPaints = paints(b);
    a.dispatchEvent(new Event("contextlost"));
    const stopped = overviewPaints(), before = detailPaints();
    el("queue").querySelectorAll("button")[2].click();
    await until(() => detailPaints() > before, "healthy detail stopped after overview loss");
    check(overviewPaints() === stopped, "lost overview still painted");
    // The detail camera follows the selected card. Use its displayed centre
    // through the canvas pointer binding while the overview remains lost.
    b.setPointerCapture = () => {};
    const rect = b.getBoundingClientRect();
    const pointer = type => b.dispatchEvent(new PointerEvent(type, {
      pointerId: 77, clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2, button: 0,
    }));
    pointer("pointerdown"); pointer("pointerup");
    await until(() => el("tray-list").children.length === 2, "detail pointer dispatch failed with overview lost");
    b.dispatchEvent(new Event("contextlost"));
    for (const canvas of [a, b]) canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    a.dispatchEvent(new Event("contextrestored"));
    await until(() => painted(a), "overview did not recover independently");
    check(!painted(b), "restored overview reopened the lost detail canvas");
    b.dispatchEvent(new Event("contextrestored"));
    await until(() => painted(a) && painted(b), "both canvases did not recover");
    el("reset").click();
    await until(() => el("tray-list").children.length === 0 && painted(a) && painted(b), "reset did not reopen outputs");
    a.dispatchEvent(new Event("contextlost"));
    for (const canvas of [a, b]) canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    el("reset").click();
    await until(() => painted(b), "reset left healthy detail closed while overview was lost");
    check(!painted(a), "reset reopened the lost overview");
    a.dispatchEvent(new Event("contextrestored"));
    await until(() => painted(a) && painted(b), "overview did not recover after reset");
    const context = a.getContext("2d"), clear = context.clearRect.bind(context);
    let failed = false;
    context.clearRect = (...args) => {
      if (!failed) { failed = true; throw Error("test paint failure"); }
      return clear(...args);
    };
    const healthy = detailPaints();
    el("next").click();
    await until(() => failed && detailPaints() > healthy, "paint failure stopped the healthy canvas");
    context.clearRect = clear;
    context.clearRect(0, 0, a.width, a.height);
    el("reset").click();
    await until(() => painted(a), "reset did not replace the failed surface");
    el("result").textContent = "passed";
  } catch (error) { document.getElementById("result").textContent = "failed " + error.message; }
})();
</script>`);
    const page = join(dir, "index.html");
    writeFileSync(page, html);
    const output = execFileSync(chrome, [
      "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run",
      "--no-default-browser-check", "--user-data-dir=" + join(dir, "profile"),
      "--virtual-time-budget=12000", "--dump-dom", pathToFileURL(page).href,
    ], { encoding: "utf8", timeout: 45000, stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(output.match(/<pre id="result">([^<]*)<\/pre>/)?.[1], "passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("playground controls take effect at input time between frames", {
  skip: chrome ? false : "Chrome is unavailable",
}, () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "playground-"));
  try {
    buildSync({
      entryPoints: [join(here, "build", "playground.js")],
      bundle: true, format: "iife", outfile: join(dir, "app.js"),
    });
    const page = join(dir, "index.html");
    const html = readFileSync(join(here, "view", "index.html"), "utf8")
      .replace('<script type="module" src="./app/playground.js"></script>', `
<pre id="result">pending</pre>
<script>
  let now = 0;
  performance.now = () => now;
  // No animation frame may arrive during this sequence.
  window.requestAnimationFrame = () => 1;
  const controls = document.querySelector("fieldset");
  const ready = new MutationObserver(() => {
    if (controls.disabled) return;
    ready.disconnect();
    const press = id => document.getElementById(id).click();
    const picture = () => document.querySelector("canvas").toDataURL();
    if (document.querySelector("#play span").textContent === "Play") press("play");
    now = 80;
    const speed = document.getElementById("rate");
    speed.value = "0.25";
    speed.dispatchEvent(new Event("input"));
    now = 160;
    press("play");
    const mixed = picture();
    press("reset");
    const start = picture();
    for (let i = 0; i < 10; ++i) press("step");
    const expected = picture();
    press("kick");
    const kicked = picture();
    press("reset");
    now = 1000;
    press("play");
    now = 1100;
    press("kick");
    now = 1110;
    press("play");
    document.getElementById("result").textContent =
      start === expected ? "no steps" :
      mixed !== expected ? "rate or pause lost time" :
      kicked !== picture() ? "kick applied retroactively" : "passed";
  });
  ready.observe(controls, { attributes: true });
</script><script src="./app.js"></script>`);
    writeFileSync(page, html);
    const output = execFileSync(chrome, [
      "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run",
      "--no-default-browser-check", "--user-data-dir=" + join(dir, "profile"),
      "--virtual-time-budget=3000", "--dump-dom", pathToFileURL(page).href,
    ], { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(output.match(/<pre id="result">([^<]*)<\/pre>/)?.[1], "passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the public playground restores a lost canvas without reviving a gesture or clock", {
  skip: chrome ? false : "Chrome is unavailable",
}, () => {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "playground-recovery-"));
  try {
    buildSync({
      entryPoints: [join(here, "build", "playground.js")],
      bundle: true, format: "iife", outfile: join(dir, "app.js"),
    });
    const page = join(dir, "index.html");
    const html = readFileSync(join(here, "view", "index.html"), "utf8")
      .replace('<script type="module" src="./app/playground.js"></script>', `
<pre id="result">pending</pre>
<script>
  let now = 0, frameId = 0;
  const frames = new Map();
  performance.now = () => now;
  window.matchMedia = () => ({ matches: true });
  window.requestAnimationFrame = callback => {
    frames.set(++frameId, callback);
    return frameId;
  };
  window.cancelAnimationFrame = id => frames.delete(id);
  const controls = document.querySelector('fieldset');
  const ready = new MutationObserver(() => {
    if (controls.disabled) return;
    ready.disconnect();
    const check = (value, message) => { if (!value) throw Error(message); };
    const press = id => document.getElementById(id).click();
    try {
      const canvas = document.querySelector('canvas');
      const ctx = canvas.getContext('2d'), draw = ctx.drawImage.bind(ctx);
      const poses = [];
      ctx.drawImage = (...args) => {
        const { a, b, c, d, e, f } = ctx.getTransform();
        poses.push([a, b, c, d, e, f]);
        return draw(...args);
      };
      const snapshot = () => JSON.stringify(poses.splice(0));
      const pixel = () => ctx.getImageData(
        Math.floor(canvas.width * (7 / 6) / 14),
        Math.floor(canvas.height * (1 - 1 / 10)), 1, 1,
      ).data[3];
      const lose = () => {
        canvas.dispatchEvent(new Event('contextlost'));
        canvas.width = canvas.width;
        check(pixel() === 0, 'canvas did not clear');
      };
      const restore = () => canvas.dispatchEvent(new Event('contextrestored'));
      canvas.setPointerCapture = () => {};
      const rect = canvas.getBoundingClientRect();
      const pointer = (type, dx = 0) => canvas.dispatchEvent(new PointerEvent(type, {
        pointerId: 7, button: 0,
        clientX: rect.left + rect.width * (7 / 6 + dx) / 14,
        clientY: rect.bottom - rect.height / 10,
      }));

      check(frames.size === 0, 'reduced motion started playback');
      poses.length = 0;
      press('reset');
      const initial = snapshot();
      check(initial !== '[]' && pixel() > 200, 'initial blocks were not drawn');
      pointer('pointerdown');
      poses.length = 0;
      lose();
      pointer('pointerdown');
      canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'k' }));
      check(poses.length === 0 && frames.size === 0, 'lost canvas accepted a press');
      restore();
      check(snapshot() === initial && pixel() > 200, 'paused canvas did not restore');
      check(frames.size === 0, 'restoration started reduced-motion playback');
      pointer('pointerup', 1);
      check(poses.length === 0, 'a canceled pointer threw after restoration');

      press('step');
      const unstruck = snapshot();
      press('reset');
      poses.length = 0;
      pointer('pointerdown');
      poses.length = 0;
      pointer('pointerup', 1);
      const struck = snapshot();
      check(struck !== '[]' && struck !== unstruck, 'a fresh throw did not work');

      press('reset');
      now = 1000;
      press('play');
      check(frames.size === 1, 'play did not schedule');
      now = 1020;
      lose();
      check(frames.size === 0, 'lost canvas kept scheduling');
      now = 2020;
      poses.length = 0;
      restore();
      const resumed = snapshot();
      check(frames.size === 1, 'active playback did not resume');
      press('play');
      press('reset');
      press('step');
      poses.length = 0;
      press('step');
      check(resumed === snapshot(), 'time without a canvas advanced the world');
      document.getElementById('result').textContent = 'passed';
    } catch (error) {
      document.getElementById('result').textContent = 'failed ' + error.message;
    }
  });
  ready.observe(controls, { attributes: true });
</script><script src="./app.js"></script>`);
    writeFileSync(page, html);
    const output = execFileSync(chrome, [
      "--headless", "--no-sandbox", "--disable-gpu", "--no-first-run",
      "--no-default-browser-check", "--user-data-dir=" + join(dir, "profile"),
      "--virtual-time-budget=3000", "--dump-dom", pathToFileURL(page).href,
    ], { encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"] });
    assert.equal(output.match(/<pre id="result">([^<]*)<\/pre>/)?.[1], "passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
