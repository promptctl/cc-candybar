// Opt-in benchmark. See design-docs/motion/README.md.
import { driveBenches } from "../../helpers/motion-benches";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runChrome } from "../../helpers/chrome-replay";
import { buildSite } from "../../helpers/pages-site";
import { testDir } from "../../helpers/test-end";

test("measure a cold Shatter row in each Motion playground host", async () => {
  const stress = process.env.MOTION_FRACTURE_STRESS;
  if (stress !== undefined && stress !== "10")
    throw Error("Set MOTION_FRACTURE_STRESS=10 or leave it unset");
  const contacts = process.env.MOTION_FRACTURE_CONTACTS ?? "scene";
  if (contacts !== "scene" && contacts !== "all")
    throw Error("Expected MOTION_FRACTURE_CONTACTS=scene or all");
  const site = testDir("motion-fracture-");
  buildSite([site]);
  await driveBenches(site, "motion-fracture");
  for (const host of ["strip", "panel"]) {
    const report = await runChrome(site, {
      html: () => readFileSync(path.join(site, "motion.html"), "utf8"),
      query: `?host=${host}&rows=${stress ?? 1}&contacts=${contacts}#scene=fracture`,
      webgl: true,
    });
    console.info(report);
  }
}, 120_000);
