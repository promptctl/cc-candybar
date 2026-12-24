import { buildSync } from "esbuild";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

// [LAW:single-enforcer] Native has one display, so the page shows at most one
// document: each visit opens its own, a return ends whatever visit was shown
// whenever the old session's hide arrives, and a visit that ends late can
// touch nothing of the one after it. The bridge runs in headless Chrome with
// WebKit's related windows faked (test/browser).
describeChrome("The window page's bridge", () => {
  test("A, B, A and B again each open their own document, a return ends the visit it replaces, and a visit that fails after the next one opened closes only its own", async () => {
    const site = testDir("ccb-renderer-bridge-");
    buildSync({
      entryPoints: [path.resolve("test/browser/renderer-bridge.ts")],
      bundle: true,
      outfile: path.join(site, "probe.js"),
      tsconfig: path.resolve("tsconfig.browser.json"),
    });
    const landed = await runChrome(site, {
      html: () =>
        '<!doctype html><meta charset="utf-8"><body><script src="probe.js"></script>',
      query: "",
      size: { width: 360, height: 240 },
    });
    expect(JSON.parse(landed)).toEqual({
      switches: {
        afterA: ["child 1"],
        afterB: ["child 2"],
        afterReturn: ["child 3"],
        afterLateHide: ["child 3"],
        // B's next visit returns to where B's replaced visit was scrolled.
        scrollTop: 5,
        disposed: ["A child 1", "B child 2", "A child 3"],
      },
      lateFailure: {
        failure: "Error: A's fonts never loaded",
        afterFailure: ["child 2"],
        scrollTop: 7,
        afterDetach: ["child 2"],
      },
    });
  }, 30_000);
});
