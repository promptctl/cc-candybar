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
    await page.goto(new URL("./dist/index.html", import.meta.url).href);
    const click = (id) => page.locator("#" + id).click({ timeout: 5000 });
    await click("cut");
    assert.ok(await page.locator("#cut").isDisabled());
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
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
    await page.locator("label").filter({ hasText: "10×" }).click();
    assert.match(await page.locator("#count").textContent(), /2,100/);
    await click("miss");
    await page.goto("about:blank");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
