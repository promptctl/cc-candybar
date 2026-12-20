import { buildSync } from "esbuild";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

describeChrome("Fitted browser transitions", () => {
  test("the fitted compositions and live renderer menu hand the terminal back with one bar, a moving effect paints its samples, and its controls answer the segment drawn under each gesture", async () => {
    const root = testDir("ccb-impact-");
    const site = path.join(root, "site");
    buildSite([site]);
    // [LAW:no-ambient-temporal-coupling] Chrome's virtual time can run
    // out before its next display refresh. Drive xterm's frame callbacks
    // on that same clock. The real renderer still has to publish the rows.
    buildSync({
      stdin: {
        contents: `
          import { guide } from "./transport.js";
          import { installed } from ${JSON.stringify(path.resolve("test/browser/installed-handoff.tsx"))};
          import { probe } from ${JSON.stringify(path.resolve("test/browser/impact.tsx"))};
          import { recovery } from ${JSON.stringify(path.resolve("test/browser/recovery.tsx"))};
          import { switchRenderers } from ${JSON.stringify(path.resolve("test/browser/handoff.tsx"))};
          import { moving } from ${JSON.stringify(path.resolve("test/browser/moving.tsx"))};
          import { gestures } from ${JSON.stringify(path.resolve("test/browser/gestures.tsx"))};
          window.requestAnimationFrame = f => window.setTimeout(() => f(performance.now()), 16);
          window.cancelAnimationFrame = id => window.clearTimeout(id);
          const report = result => {document.body.textContent=result};
          probe(guide).then(installed).then(recovery).then(()=>switchRenderers(guide)).then(()=>moving(guide)).then(()=>gestures(guide)).then(()=>report("landed"),error=>report(String(error)));
        `,
        resolveDir: site,
      },
      jsx: "automatic",
      bundle: true,
      minify: true,
      outfile: path.join(site, "probe.js"),
    });
    const html = path.join(site, "probe.html");
    writeFileSync(
      html,
      '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="xterm.css"><body>Waiting for paint<script src="probe.js"></script>',
    );
    const { stdout } = await runChrome(root, pathToFileURL(html).href, 1);
    expect(stdout.slice(-550)).toContain("<body>landed</body>");
  }, 90_000);
});
