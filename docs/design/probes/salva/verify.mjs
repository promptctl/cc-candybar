import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 900 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    await page.setContent(
      '<canvas style="width:804px"></canvas><aside></aside>',
    );
    await page.addScriptTag({
      path: fileURLToPath(new URL("./dist/check.js", import.meta.url)),
    });
    const result = await page.evaluate(() => window.result);
    console.log(engine.name(), browser.version(), JSON.stringify(result));
    await page.addInitScript(() => {
      const frame = window.requestAnimationFrame.bind(window);
      // Observe actual elapsed-time playback, including both view submissions.
      const frames = [];
      const buffers = new Set();
      const gl = WebGL2RenderingContext.prototype;
      const make = gl.createBuffer,
        drop = gl.deleteBuffer;
      gl.createBuffer = function () {
        const buffer = make.call(this);
        buffers.add(buffer);
        return buffer;
      };
      gl.deleteBuffer = function (buffer) {
        buffers.delete(buffer);
        return drop.call(this, buffer);
      };
      window.requestAnimationFrame = (cb) =>
        frame((now) => {
          const start = performance.now();
          cb(now);
          frames.push([now, performance.now() - start]);
        });
      window.measure = async (id, untilRest) => {
        frames.length = 0;
        document.getElementById(id).click();
        const state = document.getElementById("state");
        let observations = 0;
        do {
          await new Promise(frame);
          if (++observations > 1000) throw Error("still drawing");
        } while (
          untilRest ? state.textContent !== "Resting" : frames.length < 48
        );
        const total = frames.length;
        const busy = frames
          .slice(1)
          .map(([, cost]) => cost)
          .sort((a, b) => a - b);
        const interval = (frames.at(-1)[0] - frames[0][0]) / (total - 1);
        const mean = busy.reduce((a, b) => a + b, 0) / busy.length;
        const p95 = busy[Math.floor(busy.length * 0.95)];
        if (untilRest) {
          await new Promise(frame);
          await new Promise(frame);
          if (frames.length !== total)
            throw Error("idle page kept requesting frames");
        }
        return { total, first: frames[0][1], mean, p95, interval };
      };
      window.disposeStudy = () => {
        const active = buffers.size;
        window.dispatchEvent(new Event("pagehide"));
        return [active, buffers.size];
      };
    });
    await page.goto(new URL("./dist/index.html", import.meta.url).href);
    const click = (id) => page.locator("#" + id).click({ timeout: 5000 });
    await click("shake");
    await click("save");
    assert.match(await page.locator("#saved").textContent(), /s$/);
    await click("reverse");
    await page
      .locator("#speed")
      .filter({ hasText: /^-[1-9]/ })
      .waitFor({ timeout: 3000 });
    await page.locator("label").filter({ hasText: "Clear" }).click();
    await click("restore");
    assert.ok(await page.locator('input[value="skim"]').isChecked());
    await click("reset");
    const normal = await page.evaluate(() => window.measure("spin", true));
    await click("reset");
    const rect = await page.locator("canvas").boundingBox();
    const x = rect.x + rect.width * 0.43,
      y = rect.y + rect.height - 120;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 70, y - 45, { steps: 4 });
    await page.mouse.up();
    await click("shake");
    await click("turn");
    await click("pause");
    await click("save");
    await page.locator("label").filter({ hasText: "10×" }).click();
    assert.match(await page.locator("#count").textContent(), /2,100/);
    const dense = await page.evaluate(() => window.measure("spin", false));
    console.log(engine.name(), "playback", JSON.stringify({ normal, dense }));
    await click("restore");
    assert.ok(await page.locator('input[value="water"]').isChecked());
    assert.equal(await page.locator("#pause").textContent(), "Resume");
    assert.equal(await page.locator("#count").textContent(), "210 particles");
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
    await page.locator("label").filter({ hasText: "Clear" }).click();
    await click("spin");
    const [loaded, remaining] = await page.evaluate(() =>
      window.disposeStudy(),
    );
    assert.ok(loaded > 0);
    assert.equal(remaining, 0, "leaked WebGL buffers on disposal");
    await page.goto("about:blank");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
