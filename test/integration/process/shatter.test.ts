import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

describeChrome("Shatter on Pages", () => {
  // Software WebGL in CI draws hundreds of frames during edits. Give
  // each interaction sequence its own page, state and time budget.
  test.each([
    { scenario: "effects", description: "the loop hands off both ways and renders each exit and entrance" },
    { scenario: "tuning", description: "edits, presets and context recovery preserve the live meter" },
  ] as const)("$scenario — $description", async ({ scenario }) => {
    const site = path.join(testDir("ccb-shatter-"), "site");
    buildSite([site]);
    buildSync({ entryPoints: ["test/browser/shatter.ts"], outfile: path.join(site, "visitor.js"), bundle: true });
    const result = await runChrome(site, {
      html: () => readFileSync(path.join(site, "shatter.html"), "utf8") + '<script src="visitor.js"></script>',
      query: "?at=0&seed=813#" + scenario,
      size: { width: 1280, height: 960 },
      webgl: true,
    });
    expect(result).toBe(scenario);
  }, 60_000);

  test("edits survive an immediate reload independently of named presets and demo links", async () => {
    const site = path.join(testDir("ccb-shatter-"), "site");
    buildSite([site]);
    buildSync({ entryPoints: ["test/browser/shatter-reload.ts"], outfile: path.join(site, "visitor.js"), bundle: true });
    const result = await runChrome(site, {
      html: () => '<!doctype html><body><script src="visitor.js"></script>',
      query: "",
      size: { width: 1280, height: 960 },
      webgl: true,
    });
    expect(result).toBe("restored");
  }, 30_000);
});
