import { buildSync, context } from "esbuild";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

describeChrome("Published motion playground", () => {
  test("a visitor can revisit a collision and change only the entrance paint", async () => {
    const root = testDir("ccb-motion-");
    const site = path.join(root, "site");
    buildSite([site]);
    buildSync({
      entryPoints: ["test/browser/playground.ts"],
      outfile: path.join(site, "visitor.js"),
      bundle: true,
    });
    appendFileSync(path.join(site, "motion.html"), '<script src="visitor.js"></script>');
    const server = await context({});
    try {
      const { port } = await server.serve({ servedir: site, host: "127.0.0.1", port: 0 });
      const { stdout } = await runChrome(root, `http://127.0.0.1:${port}/motion.html`, 1);
      expect(stdout.slice(-450)).toContain("<body>replayed</body>");
    } finally {
      await server.dispose();
    }
  }, 60_000);
});
