import { buildSync } from "esbuild";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

// [LAW:one-source-of-truth] The body is the viewport and the bar is the rows.
// The layout is checked here with the panel's own stylesheet in headless
// Chrome, so no native window is opened.
describeChrome("The panel's page", () => {
  test("the bar lays out every fitted row at the cell height, a short viewport scrolls over it to a last row a press lands on, and a short bar sits on the bottom edge", async () => {
    const site = testDir("ccb-panel-viewport-");
    buildSync({
      entryPoints: [path.resolve("test/browser/panel-viewport.ts")],
      bundle: true,
      tsconfig: path.resolve("tsconfig.browser.json"),
      outfile: path.join(site, "probe.js"),
    });
    copyFileSync(
      path.resolve("src/window-app/panel.css"),
      path.join(site, "panel.css"),
    );
    copyFileSync(
      path.resolve("scripts/bar-web/rich-powerline.woff2"),
      path.join(site, "rich-powerline.woff2"),
    );
    const landed = await runChrome(site, {
      webgl: true,
      html: () =>
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="panel.css"><body><main></main><script src="probe.js"></script>',
      query: "",
      size: { width: 320, height: 160 },
    });
    const result: {
      viewport: number;
      tallHeight: number;
      scrollRange: number;
      barMoved: boolean;
      lastRowVisible: boolean;
      lastRowPressed: string | null;
      cellHeights: boolean;
      shortBottom: number;
    } = JSON.parse(landed);
    // Chrome's window includes its own toolbar, so the viewport is what it leaves:
    // taller than the short bar's two rows, shorter than the twelve.
    expect(result.viewport).toBeGreaterThan(32);
    expect(result.viewport).toBeLessThan(192);
    expect(result.tallHeight).toBe(192);
    expect(result.scrollRange).toBe(192 - result.viewport);
    expect(result.barMoved).toBe(false);
    expect(result.lastRowVisible).toBe(true);
    expect(result.lastRowPressed).toBe("row 11");
    expect(result.cellHeights).toBe(true);
    expect(result.shortBottom).toBe(result.viewport);
  }, 30_000);
});
