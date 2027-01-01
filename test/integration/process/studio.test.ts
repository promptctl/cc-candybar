import path from "node:path";
import { buildSync } from "esbuild";
import { buildSite } from "../../helpers/pages-site";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

describeChrome("Motion studio on Pages", () => {
  test("a custom curve reaches each real player and its controls", async () => {
    const site = path.join(testDir("ccb-studio-"), "site");
    buildSite([site]);
    buildSync({ entryPoints: ["test/browser/studio.ts"], outfile: path.join(site, "visitor.js"), bundle: true });
    const result = await runChrome(site, {
      html: () => '<!doctype html><body><script src="visitor.js"></script>',
      query: "", size: { width: 1280, height: 960 }, webgl: true,
    });
    expect(result).toBe("transferred");
  }, 60_000);
});
