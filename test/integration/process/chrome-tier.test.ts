import { buildSync } from "esbuild";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

// What every Chrome-tier phase relies on from the runner, on a bare page.
describeChrome("The Chrome tier", () => {
  test("a page sees the browser answer its layout changes and takes the browser's own pointer input", async () => {
    const site = testDir("ccb-chrome-tier-");
    buildSync({
      entryPoints: [path.resolve("test/browser/rendering.tsx")],
      bundle: true,
      outfile: path.join(site, "probe.js"),
    });
    copyFileSync(path.resolve("node_modules/@xterm/xterm/css/xterm.css"), path.join(site, "xterm.css"));
    const landed = await runChrome(site, {
      html: () => '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="xterm.css"><body><script src="probe.js"></script>',
      query: "",
      size: { width: 600, height: 700 },
    });
    expect(landed).toBe("rendered 600 px wide");
  }, 30_000);
});
