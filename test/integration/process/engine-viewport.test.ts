import { buildSync } from "esbuild";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

// [before, after] counts of the canvas requests a step made.
type Span = [before: number, after: number];
// [before, after] of the bar's box, in client pixels.
type Box = [width: number, height: number];
// [left, top] of a box, in client pixels.
type Point = [left: number, top: number];
// Where a switch's copy stands and where the bar shows, from the viewport's origin.
interface Placement {
  copy: Point;
  bar: Point;
}

// One move to another display ratio: the ratio it moved to, the canvas requests it
// made, and the bar's ink canvas after it, in device pixels.
interface Move {
  to: number;
  requests: Span;
  ink: Box;
}

interface Report {
  initial: string[];
  warnings: string[];
  hovered: Array<string | null>;
  scroll: { requests: Span; reported: Array<string | null> };
  resize: { requests: Span; bar: [Box, Box] };
  content: { requests: Span; red: number };
  // The ink canvas before any move, then the two moves: to ratio 2, then to 3.
  ratio: { before: Box; moves: [toTwo: Move, toThree: Move] };
  placed: { scrolled: Placement; bottom: Placement };
  spareMenuSuppressed: boolean;
  returned: { spare: string | null; hover: string | null };
  // The control reported last, the control under the pointer after a cell change,
  // and the control reported after it.
  hover: {
    before: string | null;
    under: string | null;
    reported: string | null;
  };
}

// [LAW:one-source-of-truth] The bar's own box is its rows at the cell height, so
// a scroll or a viewport resize moves nothing it paints, while a change to its
// rows repaints it, and a move to another display ratio repaints it at that
// ratio. The probe's resize changes the viewport's height only, so a width change
// is not probed here. The engine runs for real in a child window of headless
// Chrome, and the probe counts its canvas requests.
describeChrome("The window page's engine", () => {
  test("a scroll paints nothing and reports the control under the pointer, a viewport resize paints nothing, a change to the bar's rows repaints it, a switch's copy stands where the bar shows, and each move to another display ratio repaints the bar at that ratio", async () => {
    const site = testDir("ccb-engine-viewport-");
    buildSync({
      entryPoints: [path.resolve("test/browser/engine-viewport.ts")],
      bundle: true,
      outfile: path.join(site, "probe.js"),
      tsconfig: path.resolve("tsconfig.browser.json"),
      // The panel's production bundle defines the same.
      define: { "process.env.NODE_ENV": '"production"' },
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
        '<!doctype html><meta charset="utf-8"><body style="margin:0;overflow:hidden"><script src="probe.js"></script>',
      query: "",
      size: { width: 360, height: 240 },
    });
    const report: Report = JSON.parse(landed);
    expect(report.initial).toContain("motion");
    expect(report.warnings).toEqual([]);
    expect(report.hovered.at(-1)).toBe("first");
    // A scroll asks for no canvas, and reports the control now under the pointer.
    expect(report.scroll.requests[1]).toBe(report.scroll.requests[0]);
    expect(report.scroll.reported.at(-1)).toBe("second");
    // A viewport resize over an unchanged bar asks for no canvas.
    expect(report.resize.bar[1]).toEqual(report.resize.bar[0]);
    expect(report.resize.requests[1]).toBe(report.resize.requests[0]);
    // A change to the bar's rows asks for its canvases again.
    expect(report.content.red).toBe(255);
    expect(report.content.requests[1]).toBeGreaterThan(
      report.content.requests[0],
    );
    // A switch's copy stands where the bar shows, whether the bar is scrolled under
    // the viewport (its top above the origin) or pushed to the bottom edge.
    expect(report.placed.scrolled.bar[1]).toBeLessThan(0);
    expect(report.placed.scrolled.copy).toEqual(report.placed.scrolled.bar);
    expect(report.placed.bottom.bar[1]).toBeGreaterThan(0);
    expect(report.placed.bottom.copy).toEqual(report.placed.bottom.bar);
    // A press in the spare rows above the bar gets no page menu from WebKit.
    expect(report.spareMenuSuppressed).toBe(true);
    // A move to another display ratio repaints the bar at that ratio. The second
    // move repaints too, so the query was re-armed for the ratio the first set.
    // Doubled and tripled sizes say nothing unless the bar had ink to scale.
    expect(report.ratio.before[0]).toBeGreaterThan(0);
    expect(report.ratio.before[1]).toBeGreaterThan(0);
    const [toTwo, toThree] = report.ratio.moves;
    expect(toTwo.requests[1]).toBeGreaterThan(toTwo.requests[0]);
    expect(toTwo.ink).toEqual([
      2 * report.ratio.before[0],
      2 * report.ratio.before[1],
    ]);
    expect(toThree.requests[1]).toBeGreaterThan(toThree.requests[0]);
    expect(toThree.ink).toEqual([
      3 * report.ratio.before[0],
      3 * report.ratio.before[1],
    ]);
    // A cell change moves the rows under a pointer that has not moved. The control now
    // under it differs from the one reported, and is reported again.
    expect(report.hover.under).not.toBe(report.hover.before);
    expect(report.hover.reported).toBe(report.hover.under);
    expect(report.returned).toEqual({
      spare: null,
      hover: "replacement",
    });
  }, 30_000);
});

describeChrome("Motion panel", () => {
  test("fitted controls follow the accepted material across samples, scrolling and refits", async () => {
    const site = testDir("ccb-motion-panel-");
    buildSync({
      entryPoints: [path.resolve("test/browser/motion-panel.ts")],
      bundle: true,
      outfile: path.join(site, "probe.js"),
      tsconfig: path.resolve("tsconfig.browser.json"),
      define: { "process.env.NODE_ENV": '"production"' },
    });
    copyFileSync(
      path.resolve("src/window-app/panel.css"),
      path.join(site, "panel.css"),
    );
    copyFileSync(
      path.resolve("scripts/bar-web/rich-powerline.woff2"),
      path.join(site, "rich-powerline.woff2"),
    );
    const result = await runChrome(site, {
      html: () => '<!doctype html><body><script src="probe.js"></script>',
      query: "",
      webgl: true,
      size: { width: 360, height: 240 },
    });
    expect(JSON.parse(result)).toEqual({
      before: [255, 0, 0],
      seam: [
        [255, 0, 0],
        [0, 68, 255],
      ],
      inert: true,
      hover: "meter",
      action: "reading",
      presses: [
        {
          kind: "press",
          revision: 7,
          at: { row: 1, run: 1 },
          button: 2,
          ctrl: true,
          shift: false,
          alt: true,
        },
      ],
      after: [0, 255, 0],
      numeral: true,
      stale: false,
      idle: true,
      reused: true,
      disposed: true,
      faults: [],
    });
  });
});

describeChrome("Installed Motion switches", () => {
  test("held readings, departures and arrivals share the accepted surface and its hit coordinates", async () => {
    const site = testDir("ccb-motion-switch-");
    buildSync({
      entryPoints: [path.resolve("test/browser/installed-handoff.ts")],
      bundle: true,
      outfile: path.join(site, "probe.js"),
      tsconfig: path.resolve("tsconfig.browser.json"),
    });
    const result = await runChrome(site, {
      html: () => '<!doctype html><body><script src="probe.js"></script>',
      query: "",
      webgl: true,
      size: { width: 360, height: 240 },
    });
    expect(JSON.parse(result)).toEqual([
      "complete",
      "resized",
      "motion disabled",
      "motion disabled",
      "complete",
    ]);
  });
});
