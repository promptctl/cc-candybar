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
  "touch and keyboard change the printed sheet, pause holds it, and tougher stock resists",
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
<pre id="result" hidden>pending</pre>
<script>
let nextFrame;
window.requestAnimationFrame = cb => {nextFrame=cb;return 1;};
</script>
<script src="./app.js"></script>
<script>
(async () => {
  const el = id => document.getElementById(id);
  const check = (v, message) => { if (!v) throw Error(message); };
  try {
    while(el("tools").disabled) await new Promise(r=>setTimeout(r,20));
    const canvas=el("scene"), ctx=canvas.getContext("2d",{willReadFrequently:true});
    let clock=performance.now();
    const advance=count=>{clock=Math.max(clock,performance.now());while(count-->0)nextFrame(clock+=40)};
    advance(1);
    const r=canvas.getBoundingClientRect(), x=r.left+r.width/2,y=r.top+r.height/2;
    const pixels=()=>ctx.getImageData(0,0,canvas.width,canvas.height).data;
    const changes=(a,b)=>a.reduce((n,v,i)=>n+(Math.abs(v-b[i])>32?1:0),0);
    const initial=pixels();
    check(initial.some((v,i)=>i%4===3 && v===255),"the sheet is visible");
    check(document.elementFromPoint(x,y)===canvas,"the sheet is reachable");
    const tap=()=>{
      for(const type of ["pointerdown","pointerup"])
        canvas.dispatchEvent(new PointerEvent(type,{pointerId:1,pointerType:"touch",clientX:x,clientY:y,bubbles:true}));
    };
    const setEnergy=value=>{
      el("energy").value=value;
      el("energy").dispatchEvent(new Event("input",{bubbles:true}));
    };
    for(const type of ["keydown","keyup"])
      canvas.dispatchEvent(new KeyboardEvent(type,{key:" ",ctrlKey:true,bubbles:true}));
    advance(12);
    check(!changes(initial,pixels()),"a system shortcut must leave the sheet alone");
    setEnergy(2);tap();advance(24);
    check(changes(initial,pixels())>20,"a light strike leaves cracks");
    document.querySelector('[data-material="titanium"]').click();advance(24);
    const held=pixels();advance(8);
    check(changes(initial,held)>20,"the sheet retains visible yielding");
    check(!changes(held,pixels()),"titanium stays together under the same blow");
    el("reset").click();
    document.querySelector('[data-material="glass"]').click();
    setEnergy(10);
    canvas.focus();
    for(const type of ["keydown","keyup"])canvas.dispatchEvent(new KeyboardEvent(type,{key:" ",bubbles:true}));
    advance(34);
    const released=pixels();
    check(changes(initial,released)>initial.length*.06,"a larger strike moves artwork away from the break");
    el("play").click();advance(15);
    check(!changes(released,pixels()),"pause holds moving pieces");
    el("reset").click();advance(2);
    check(!changes(initial,pixels()),"reset restores the intact sheet");
    el("compare").click();advance(35);
    const tiles=Array.from(el("grid").querySelectorAll("canvas"));
    const panels=()=>tiles.map(c=>c.getContext("2d").getImageData(0,0,c.width,c.height).data);
    const compared=panels();
    check(compared.length===7 && compared.every(p=>p.some(v=>v>0)),"mounted comparison has seven visible samples");
    el("angle").value="45";
    el("angle").dispatchEvent(new Event("change"));advance(35);
    const flipped=panels();
    check(flipped.filter((p,i)=>changes(p,compared[i])>20).length===2,"only two fiber directions should change");
    const tile=tiles[0], box=tile.getBoundingClientRect();
    tile.dispatchEvent(new MouseEvent("click",{clientX:box.left+box.width*.4,clientY:box.top+box.height*.5}));
    advance(35);
    check(panels().every((p,i)=>changes(p,flipped[i])>20),"changing impact point reaches every sheet");
    const moved=panels();
    for(const key of ["ArrowRight","ArrowUp"," "])
      tile.dispatchEvent(new KeyboardEvent("keydown",{key,bubbles:true}));
    advance(35);
    check(panels().every((p,i)=>changes(p,moved[i])>20),"keyboard aiming moves the common hit");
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
