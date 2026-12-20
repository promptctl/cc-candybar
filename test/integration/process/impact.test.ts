import { buildSync } from "esbuild";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

const phase = (name: string) => path.resolve("test/browser", name);

// [LAW:no-ambient-temporal-coupling] exception: each page runs its phases
// inside one virtual-time budget, and a phase's waits on real work spend
// more of it on a slower machine, so landing still depends on the machine.
// The phases are split across pages to leave headroom, and each page
// reports which phase it is in and how much virtual time it took, so an
// overrun names its phase and every run shows its headroom.
async function land(chain: string) {
  const root = testDir("ccb-impact-");
  const site = path.join(root, "site");
  buildSite([site]);
  // Chrome's virtual time can run out before its next display refresh.
  // Drive xterm's frame callbacks on that same clock. The real renderer
  // still has to publish the rows.
  buildSync({
    stdin: {
      contents: `
        import { guide } from "./transport.js";
        import { installed } from ${JSON.stringify(phase("installed-handoff.tsx"))};
        import { probe } from ${JSON.stringify(phase("impact.tsx"))};
        import { recovery } from ${JSON.stringify(phase("recovery.tsx"))};
        import { switchRenderers } from ${JSON.stringify(phase("handoff.tsx"))};
        import { moving } from ${JSON.stringify(phase("moving.tsx"))};
        import { gestures } from ${JSON.stringify(phase("gestures.tsx"))};
        window.requestAnimationFrame = f => window.setTimeout(() => f(performance.now()), 16);
        window.cancelAnimationFrame = id => window.clearTimeout(id);
        const began = [];
        const enter = (name, run) => value => {
          document.documentElement.dataset.phase = name;
          began.push(name + " from " + Math.round(performance.now()));
          return run(value);
        };
        const report = result => {document.body.textContent = result};
        Promise.resolve()${chain}.then(()=>report("landed at " + Math.round(performance.now()) + " ms (" + began.join(", ") + ")"),error=>report(String(error)));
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
  const landed = /<body>landed at (\d+ ms \([^<]*\))<\/body>/.exec(stdout);
  if (!landed) {
    const at = /<html[^>]*data-phase="([^"]*)"/.exec(stdout)?.[1] ?? "no";
    throw Error(`The page did not land; it ended in the ${at} phase:\n${stdout.slice(-550)}`);
  }
  console.info(`landed at ${landed[1]} of virtual time`);
}

describeChrome("Fitted browser transitions", () => {
  test("the fitted compositions hand the terminal back, a moving effect paints its samples, and its controls answer the segment drawn under each gesture", async () => {
    await land(`.then(enter("probe", () => probe(guide))).then(enter("installed", installed)).then(enter("recovery", recovery)).then(enter("moving", () => moving(guide))).then(enter("gestures", () => gestures(guide)))`);
  }, 90_000);

  test("the live renderer menu hands the terminal back with one bar", async () => {
    await land(`.then(enter("switchRenderers", () => switchRenderers(guide)))`);
  }, 90_000);
});
