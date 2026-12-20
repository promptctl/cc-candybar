import { buildSync } from "esbuild";
import path from "node:path";
import { describeChrome, runChrome, type Page } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

const phase = (name: string) => path.resolve("test/browser", name);

// A bare document the phases draw into.
const PROBE: Page = {
  html: () => '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="xterm.css"><body>Waiting for paint<script src="probe.js"></script>',
  query: "",
};

// Runs a chain of phases on one page in real time. Each phase announces
// itself on the page's console, so a failure, or a test's end, names the
// phase it stopped in, and the landing reports when each phase began.
async function land(chain: string) {
  const site = path.join(testDir("ccb-impact-"), "site");
  buildSite([site]);
  buildSync({
    stdin: {
      contents: `
        import { guide } from "./transport.js";
        import { land } from ${JSON.stringify(phase("runner.ts"))};
        import { installed } from ${JSON.stringify(phase("installed-handoff.tsx"))};
        import { probe } from ${JSON.stringify(phase("impact.tsx"))};
        import { recovery } from ${JSON.stringify(phase("recovery.tsx"))};
        import { switchRenderers } from ${JSON.stringify(phase("handoff.tsx"))};
        import { moving } from ${JSON.stringify(phase("moving.tsx"))};
        import { gestures } from ${JSON.stringify(phase("gestures.tsx"))};
        const began = [];
        const enter = (name, run) => value => {
          console.info("phase " + name);
          began.push(name + " from " + Math.round(performance.now()));
          return run(value);
        };
        land(Promise.resolve()${chain}.then(() => "landed at " + Math.round(performance.now()) + " ms (" + began.join(", ") + ")"));
      `,
      resolveDir: site,
    },
    jsx: "automatic",
    bundle: true,
    minify: true,
    outfile: path.join(site, "probe.js"),
  });
  const landed = await runChrome(site, PROBE);
  console.info(landed);
  expect(landed).toMatch(/^landed at /);
}

// Each test is a page of its own because each asserts its own claim. A page
// in real time holds any number of phases, so none is split off for time.
describeChrome("Fitted browser transitions", () => {
  test("the fitted compositions hand the terminal back, a moving effect paints its samples, and its controls answer the segment drawn under each gesture", async () => {
    await land(`.then(enter("probe", () => probe(guide))).then(enter("installed", installed)).then(enter("recovery", recovery)).then(enter("moving", () => moving(guide))).then(enter("gestures", () => gestures(guide)))`);
  }, 90_000);

  test("the live renderer menu hands the terminal back with one bar", async () => {
    await land(`.then(enter("switchRenderers", () => switchRenderers(guide)))`);
  }, 90_000);
});
