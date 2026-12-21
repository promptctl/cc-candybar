import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

describeChrome("Published motion playground", () => {
  test("a visitor can revisit a collision and change only the entrance paint", async () => {
    const site = path.join(testDir("ccb-motion-"), "site");
    buildSite([site]);
    buildSync({
      entryPoints: ["test/browser/playground.ts"],
      outfile: path.join(site, "visitor.js"),
      bundle: true,
    });
    const landed = await runChrome(site, {
      html: () => readFileSync(path.join(site, "motion.html"), "utf8") + '<script src="visitor.js"></script>',
      query: "",
    });
    expect(landed).toBe("replayed");
  }, 60_000);
});
