import { buildSync } from "esbuild";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

// [before, after] counts of the canvas requests a step made.
type Span = [before: number, after: number];
// [before, after] of the bar's box, in client pixels.
type Box = [width: number, height: number];

interface Report {
  initial: string[];
  warnings: string[];
  hovered: Array<string | null>;
  scroll: { requests: Span; reported: Array<string | null> };
  resize: { requests: Span; bar: [Box, Box] };
  content: { requests: Span; text: string | null };
}

// [LAW:one-source-of-truth] The bar's own box is its rows at the cell height, so
// a scroll or a viewport resize moves nothing it paints, while a change to its
// rows repaints it. The engine runs for real in a child window of headless
// Chrome, and the probe counts its canvas requests.
describeChrome("The window page's engine", () => {
  test("a scroll paints nothing and reports the control under the pointer, a viewport resize paints nothing, and a change to the bar's rows repaints it", async () => {
    const site = testDir("ccb-engine-viewport-");
    buildSync({
      entryPoints: [path.resolve("test/browser/engine-viewport.ts")],
      bundle: true,
      outfile: path.join(site, "probe.js"),
      tsconfig: path.resolve("tsconfig.browser.json"),
      // The panel's production bundle defines the same.
      define: { "process.env.NODE_ENV": '"production"' },
    });
    copyFileSync(path.resolve("src/window-app/panel.css"), path.join(site, "panel.css"));
    const landed = await runChrome(site, {
      html: () =>
        '<!doctype html><meta charset="utf-8"><body style="margin:0;overflow:hidden"><script src="probe.js"></script>',
      query: "",
      size: { width: 360, height: 240 },
    });
    const report: Report = JSON.parse(landed);
    // The counts mean something only if the palette's install asked for both of
    // its named layers and painted without a warning.
    expect(report.initial).toEqual(expect.arrayContaining(["candybar-ink", "candybar-paper"]));
    expect(report.warnings).toEqual([]);
    expect(report.hovered.at(-1)).toBe("first");
    // A scroll asks for no canvas, and reports the control now under the pointer.
    expect(report.scroll.requests[1]).toBe(report.scroll.requests[0]);
    expect(report.scroll.reported.at(-1)).toBe("second");
    // A viewport resize over an unchanged bar asks for no canvas.
    expect(report.resize.bar[1]).toEqual(report.resize.bar[0]);
    expect(report.resize.requests[1]).toBe(report.resize.requests[0]);
    // A change to the bar's rows asks for its canvases again.
    expect(report.content.text).toBe("row 3 changed");
    expect(report.content.requests[1]).toBeGreaterThan(report.content.requests[0]);
  }, 30_000);
});
