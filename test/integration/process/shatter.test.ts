import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

describeChrome("Shatter on Pages", () => {
  test("exit goes dark, live ink sits on arriving chips and the new action survives the last ember", async () => {
    const site = path.join(testDir("ccb-shatter-"), "site");
    buildSite([site]);
    buildSync({ entryPoints: ["test/browser/shatter.ts"], outfile: path.join(site, "visitor.js"), bundle: true });
    const result = await runChrome(site, {
      html: () => readFileSync(path.join(site, "shatter.html"), "utf8") + '<script src="visitor.js"></script>',
      query: "?mode=assemble&at=0&seed=813",
      size: { width: 1280, height: 960 },
      webgl: true,
    });
    expect(result).toBe("reassembled");
  }, 60_000);
});
