import { driveBenches } from "../../helpers/motion-benches";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

describeChrome("Published motion playground", () => {
  test("visitors exercise elastic support, rail couplers, cut impacts, pointer grab and history across RichJS and React", async () => {
    const site = path.join(testDir("ccb-motion-"), "site");
    buildSite([site]);
    buildSync({
      entryPoints: ["test/browser/playground.ts"],
      outfile: path.join(site, "visitor.js"),
      bundle: true,
    });
    const landed = await runChrome(site, {
      html: () =>
        readFileSync(path.join(site, "motion.html"), "utf8").replace(
          "</body>",
          '<script src="visitor.js"></script></body>',
        ),
      query: "",
      size: { width: 1280, height: 960 },
      webgl: true,
    });
    expect(landed).toBe("verified playground benches");
  }, 60_000);

  test("empty rows leave falling chips visible at both floor heights", async () => {
    const site = testDir("ccb-motion-spacing-");
    buildSite([site]);
    await driveBenches(site, "motion-spacing");
    expect(
      await runChrome(site, {
        html: () => readFileSync(path.join(site, "motion.html"), "utf8"),
        query: "#scene=fracture",
        size: { width: 1210, height: 850 },
        webgl: true,
      }),
    ).toBe("verified fracture spacing");
  }, 60_000);
});
