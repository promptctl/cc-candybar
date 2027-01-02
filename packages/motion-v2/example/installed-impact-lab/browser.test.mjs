import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { browserResult } from "../../test/browser-result.mjs";

const chrome = [
  process.env.CANDYMOTION_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].find((path) => path && existsSync(path));

test(
  "the live workbench accepts touch, keyboard, changing causes and view reattachment",
  {
    skip: chrome ? false : "Chrome is unavailable",
  },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "impact-browser-"));
    try {
      const here = fileURLToPath(new URL(".", import.meta.url));
      const bundle = buildSync({
        entryPoints: [join(here, "build/live-display.js")],
        bundle: true,
        format: "iife",
        platform: "browser",
        write: false,
      }).outputFiles[0].text;
      writeFileSync(join(dir, "app.js"), bundle);
      writeFileSync(
        join(dir, "study.css"),
        readFileSync(join(here, "view/study.css")),
      );
      const html = readFileSync(join(here, "view/index.html"), "utf8")
        .replace("./app/study.css", "./study.css")
        .replace(
          '<script type="module" src="./app/live-display.js"></script>',
          `
<pre id="result">pending</pre><script src="./app.js"></script>
<script>
(async () => {
  const el = id => document.getElementById(id);
  const check = (v, message) => { if (!v) throw Error(message); };
  const until = async (predicate, message) => {
    for (let i = 0; i < 250; i++) { if (predicate()) return; await new Promise(r => setTimeout(r, 20)); }
    throw Error(message);
  };
  const change = (id, value, event = "input") => { el(id).value = value; el(id).dispatchEvent(new Event(event, {bubbles:true})); };
  const step = n => { for (let i = 0; i < n; i++) el("step").click(); };
  try {
    await until(() => !el("controls").disabled, "cold load");
    check(innerWidth === 568 && innerHeight === 320, "landscape viewport");
    el("reset").scrollIntoView({block:"center"});
    const resetRect = el("reset").getBoundingClientRect();
    check(document.elementFromPoint(resetRect.x + resetRect.width/2, resetRect.y + resetRect.height/2)?.closest("button") === el("reset"), "landscape reset remains reachable");
    const strikeTool = document.querySelector('[data-tool="strike"]');
    strikeTool.scrollIntoView({block:"center"});
    const toolRect = strikeTool.getBoundingClientRect();
    check(document.elementFromPoint(toolRect.x + toolRect.width/2, toolRect.y + toolRect.height/2)?.closest("button") === strikeTool, "landscape tools remain reachable");
    if (el("play").textContent === "Pause") el("play").click();
    const canvas = el("bench");
    check(canvas.getContext("2d").getImageData(1, 1, 1, 1).data[3], "initial canvas");
    change("place-x", "4"); change("place-y", "2"); el("place").click();
    el("catch").click();
    check(el("input").textContent.includes("2.60, 0.90"), "catch the selected material mark");
    el("reset").click();
    el("throw").click(); step(8);
    check(el("measure").textContent.includes("2 pieces") && el("measure").textContent.includes("8 live"), "hard strike and seam spray");
    check(el("activity").textContent === "Pane separated", "persistent split evidence");
    el("join-start").click();
    el("piece").selectedIndex = 1; el("piece").dispatchEvent(new Event("change"));
    el("join-finish").click();
    check(el("activity").textContent === "Pieces joined", "keyboard join");
    el("release").click();
    el("reset").click(); change("speed", "0.2"); el("throw").click(); step(300);
    check(el("measure").textContent.includes("1 piece") && el("activity").textContent === "Pane stayed whole" &&
      el("measure").textContent.includes("Contact impulse"), "gentle hit leaves pane whole");
    el("reset").click(); change("speed", "10");
    el("collisions").click(); el("cohesion").click();
    el("collisions").click(); el("cohesion").click();
    el("solid").click(); change("direction", "horizontal", "change");
    el("throw").click(); step(10);
    check(el("activity").textContent === "Pane stayed whole", "intact rim strike evidence: " + el("activity").textContent);
    change("direction", "vertical", "change");
    el("punched").click(); document.querySelector('[data-tool="strike"]').click();
    change("place-x", "2.4"); change("place-y", "2.6"); el("place").click(); step(6);
    check(!el("retry").hidden, "refused manual step");
    canvas.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowRight", bubbles:true}));
    check(!el("retry").hidden, "keyboard step respects refusal");
    change("direction", "diagonal", "change"); el("retry").click();
    check(el("retry").hidden && el("play").textContent === "Play", "manual retry remains paused");
    document.querySelector('[data-tool="nozzle"]').click();
    change("place-x", ""); el("place").click();
    check(el("activity").textContent === "Action needs a new input", "invalid nozzle rejected");
    el("burst").click(); step(2);
    check(/[1-9][0-9]* live/.test(el("measure").textContent), "previous nozzle remains usable");
    el("reset").click(); change("direction", "vertical", "change");
    el("enable-a").click(); el("enable-b").click(); el("burst").click(); step(3);
    check(el("measure").textContent.includes("served") && !el("wind").textContent.includes("emit a grain"), "wind sample");
    check(el("motion").textContent.includes("m/s") && el("motion").textContent.includes("Grain"), "selected motion");
    check(!el("exchange").hidden && el("exchange").textContent.includes("impulse"), "accepted grain exchange");
    const secondGrain = el("grain").options[1].value;
    change("grain", secondGrain, "change");
    check(el("motion").textContent.includes(secondGrain) &&
      el("exchange").textContent.includes("on " + secondGrain), "selected grain owns its exchange");
    el("view").click(); const tick = el("clock").textContent; step(3);
    check(el("clock").textContent !== tick && canvas.style.visibility === "hidden", "detached simulation");
    el("view").click(); check(canvas.style.visibility !== "hidden", "reattach");
    canvas.dispatchEvent(new Event("contextlost")); canvas.dispatchEvent(new Event("contextrestored"));
    canvas.setPointerCapture = () => {};
    const pointer = (type, x, y) => {
      const r = canvas.getBoundingClientRect(), scale = Math.min(r.width / 9.2, r.height / 5.4);
      canvas.dispatchEvent(new PointerEvent(type, {pointerId:9, pointerType:"touch", button:0,
        clientX:r.left + r.width/2 + (x-4.25)*scale, clientY:r.top + r.height/2 + (2.2-y)*scale}));
    };
    for (const closePath of [false, true]) {
      document.querySelector('[data-tool="draw"]').click();
      pointer("pointerdown", 1, 1);
      pointer("pointermove", 5, 1); pointer("pointermove", 5, 3); pointer("pointermove", 1, 3);
      if (closePath) pointer("pointermove", 1, 1);
      pointer("pointerup", 1, closePath ? 1 : 3);
      check(el("activity").textContent === "Pane drawn", "pointer outline closure: " + el("message").textContent);
    }
    const beforeInvalid = el("clock").textContent;
    el("outline").value = [",1","5,1","5,3","1,3"].join(String.fromCharCode(10));
    el("draw-submit").click();
    check(el("activity").textContent === "Action needs a new input" && el("clock").textContent === beforeInvalid, "missing coordinate preserves scene");
    el("punched").click(); document.querySelector('[data-tool="inspect"]').click();
    pointer("pointerdown", 2.4, 2.1);
    check(el("message").textContent.includes("first exit requires an interior start"), "probe in hole");
    el("catch").click(); check(el("activity").textContent === "Action needs a new input", "joint requires material");
    const shortcut = new KeyboardEvent("keydown", {key:"s", ctrlKey:true, bubbles:true, cancelable:true});
    canvas.dispatchEvent(shortcut); check(!shortcut.defaultPrevented, "modified shortcut belongs to browser");
    el("solid").click(); document.querySelector('[data-tool="punch"]').click();
    pointer("pointerdown", 3.1, 1.7); pointer("pointermove", 3.7, 2.3); pointer("pointerup", 3.7, 2.3);
    check(el("activity").textContent === "Pane punched", "touch punch: " + el("message").textContent);
    document.querySelector('[data-tool="inspect"]').click(); pointer("pointerdown", 2.5, 2.1);
    check(el("activity").textContent.startsWith("Probe"), "geometry probe");
    el("outline").value = "1,1\\n5,1\\n5,3\\n1,3"; el("draw-submit").click();
    check(el("activity").textContent === "Pane drawn", "keyboard outline");
    canvas.focus(); canvas.dispatchEvent(new KeyboardEvent("keydown", {key:"s", bubbles:true}));
    check(el("activity").textContent === "Striker launched", "keyboard strike");
    el("outline").value = ["1,1","7,1","7,1.08","1.08,1.08","1.08,4","1,4"].join(String.fromCharCode(10));
    el("draw-submit").click(); step(1);
    check(el("activity").textContent === "Pane drawn", "thin outline remains usable");
    el("solid").click(); document.querySelector('[data-tool="punch"]').click();
    pointer("pointerdown", 1.45, 1.15); pointer("pointerup", 5.35, 3.05); step(1);
    check(el("activity").textContent === "Pane punched", "thin frame remains usable");
    el("catch").click(); check(el("activity").textContent === "Hinge attached", "thin frame can be caught");
    el("reset").click(); document.querySelector('[data-tool="inspect"]').click();
    el("burst").click(); step(1); pointer("pointerdown", 3.46, 1);
    check(el("activity").textContent === "Grain selected" && el("motion").textContent.includes("Grain 2"), "nearest displayed grain");
    el("solid").click(); el("throw").click(); step(6); el("play").click();
    const now = performance.now.bind(performance);
    Object.defineProperty(performance, "now", {configurable:true, value:() => now() + 100});
    try {
      pointer("pointerdown", 3.4, 2.1);
      check(el("message").textContent.includes("separated"), "retired displayed piece is not replaced by a successor");
    } finally { delete performance.now; }
    el("play").click();
    el("result").textContent = "passed";
  } catch (e) { el("result").textContent = "failed " + e.message; }
})();
</script>`,
        );
      const page = join(dir, "test.html");
      writeFileSync(page, html);
      assert.equal(
        await browserResult(chrome, page, join(dir, "profile"), {
          width: 568,
          height: 320,
        }),
        "passed",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
