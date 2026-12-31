import { settingNameOf } from "../../../src/config/globals-fields";
import { settingPath } from "../../helpers/setting-path";
import { buildSync } from "esbuild";
import { strFromU8, unzipSync } from "fflate";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ADOPTED, adoptionOf, fileOf } from "../../browser/adoption";
import { describeChrome, runChrome, type Page } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

const phase = (name: string) => path.resolve("test/browser", name);
const from = (name: string, module: string) => `import { ${name} } from ${JSON.stringify(module)};`;

// A page the phases run on, and the imports that bring its phases in.
type Stage = Page & { imports: string };

// A bare document the phases draw into, over the guide built beside it.
const PHASES: Stage = {
  html: () => '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="xterm.css"><body>Waiting for paint<script src="probe.js"></script>',
  query: "",
  webgl: true,
  imports: [
    from("guide", "./transport.js"),
    from("probe", phase("impact.tsx")),
    from("switchRenderers", phase("handoff.tsx")),
    from("moving", phase("moving.tsx")),
    from("gestures", phase("gestures.tsx")),
    from("legible", phase("legible.tsx")),
    from("traced", phase("traced.tsx")),
    from("recovered", phase("recovered.tsx")),
    from("adopted", phase("adopted.tsx")),
  ].join("\n"),
};

// The built homepage as a visitor opens it on Qwen's recipe. It boots
// itself, so its phases import nothing of the site: a second copy of the
// guide would run a second session beside the page's own. The phases'
// script is classic, so it runs as the page parses and sets the landing
// the runner reads after load.
const homepage = (size?: Page["size"]): Stage => ({
  // The guide offers Explore workspace without WebGPU. Keep the panel's
  // WebGL enabled independently, as it is on a visitor's CPU-only session.
  html: site => readFileSync(path.join(site, "index.html"), "utf8") +
    '<script>Object.defineProperty(navigator, "gpu", { value: undefined })</script><script src="probe.js"></script>',
  query: "?recipe=qwen",
  webgl: true,
  size,
  imports: [from("afterglow", phase("afterglow.tsx")), from("adopt", phase("adopt.tsx"))].join("\n"),
});

// A built site the test's pages are served from.
function built() {
  const site = path.join(testDir("ccb-impact-"), "site");
  buildSite([site]);
  return site;
}

// Runs a chain of phases on one page of a built site in real time. Each
// phase announces itself on the page's console, so a failure, or a test's
// end, names the phase it stopped in, and the landing reports when each
// phase began. The page lands on what its last phase returned.
async function run(site: string, stage: Stage, chain: string): Promise<unknown> {
  buildSync({
    // Resolve the panel's Motion imports from the same sources as site/build.mjs.
    tsconfig: path.resolve("tsconfig.browser.json"),
    stdin: {
      contents: `
        ${from("land", phase("runner.ts"))}
        ${stage.imports}
        const began = [];
        const enter = (name, run) => value => {
          console.info("phase " + name);
          began.push(name + " from " + Math.round(performance.now()));
          return run(value);
        };
        land(Promise.resolve()${chain}.then(value => JSON.stringify({
          value, landed: "landed at " + Math.round(performance.now()) + " ms (" + began.join(", ") + ")",
        })));
      `,
      resolveDir: site,
    },
    jsx: "automatic",
    bundle: true,
    minify: true,
    outfile: path.join(site, "probe.js"),
  });
  const { value, landed } = JSON.parse(await runChrome(site, stage)) as { value: unknown; landed: string };
  console.info(landed);
  return value;
}

const land = (stage: Stage, chain: string) => run(built(), stage, chain);

// Each test is a page of its own because each asserts its own claim. A page
// in real time holds any number of phases, so none is split off for time.
describeChrome("Fitted browser transitions", () => {

  test("the website animates startup and menu changes and accepts input on the moving bar", async () => {
    await land(PHASES, `
      .then(enter("startup and menu Shatter", () => probe(guide)))
      .then(enter("moving", () => moving(guide)))
      .then(enter("gestures", () => gestures(guide)))
    `);
  }, 90_000);

  test("the live renderer menu hands the terminal back with one bar", async () => {
    const paths = {
      startup: settingPath(settingNameOf("startupAnimation")).map(step => step.label),
      switch: settingPath(settingNameOf("switchAnimation")).map(step => step.label),
      renderer: settingPath("renderer").map(step => step.label),
    };
    await land(PHASES, `.then(enter("switchRenderers", () => switchRenderers(guide, ${JSON.stringify(paths)})))`);
  }, 90_000);

  test("a reading the light crosses stays legible in a dark and a light palette", async () => {
    await land(PHASES, `.then(enter("legible", () => legible(guide)))`);
  }, 90_000);

  test("a returned tool call lights the reading it checked, including across a reflow", async () => {
    await land(PHASES, `.then(enter("traced", () => traced(guide)))`);
  }, 90_000);

  test("a saved edit lights only the readings whose outcome it changed, and nothing replays it", async () => {
    await land(PHASES, `.then(enter("recovered", () => recovered(guide)))`);
  }, 90_000);

  // [LAW:one-source-of-truth] The fresh project's config and plugin files
  // are only what the Qwen page's buttons handed over, written where an
  // author unzips them. The service that reports on it is the repository's,
  // which is the one the kit ships.
  test("an author inspects /health on the Qwen page, copies it with the service kit, and it moves on a real repair in a fresh project and a terminal", async () => {
    const site = built();
    const { config, kitBase64 } = adoptionOf(await run(site, homepage(), `.then(enter("adopt", adopt))`));
    mkdirSync(path.join(site, path.dirname(ADOPTED.config)), { recursive: true });
    writeFileSync(path.join(site, ADOPTED.config), config);
    const zip = Buffer.from(kitBase64, "base64");
    writeFileSync(path.join(site, ADOPTED.kit), zip);
    // The fresh page drives the repository's Service while its guide runs
    // the kit's files, so the kit's app.mjs must be the repository's. Its
    // html.mjs is the document parser bundled for offline use, with no
    // repository copy to compare.
    const shipped = strFromU8(fileOf(unzipSync(zip), "plugins/service/app.mjs"));
    expect(shipped).toBe(readFileSync("examples/plugins/service/app.mjs", "utf8"));
    await run(site, PHASES, `.then(enter("adopted", () => adopted(guide)))`);
  }, 90_000);

  // Chrome's default window, and one under the 640 px layout.
  test.each([
    ["Chrome's default window", undefined],
    ["a 560 px window", { width: 560, height: 900 }],
  ])("the Afterglow page keeps its bar operable through the tutorial, Inspect, a font change, maximizing and the floating windows in %s", async (_, size) => {
    await land(homepage(size), `.then(enter("afterglow", afterglow))`);
  }, 90_000);
});
