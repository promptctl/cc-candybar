// Opt-in benchmark. See design-docs/motion/README.md.
import { build } from "esbuild";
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
  // [LAW:locality-or-seam] Supply the playground's optional display clock
  // at the host boundary. The page, controls, scene and renderer are real.
  await build({
    entryPoints: ["site/ui/motion.tsx"],
    outfile: path.join(site, "motion-player.js"),
    tsconfig: "tsconfig.browser.json",
    bundle: true,
    format: "esm",
    target: "es2022",
    minify: true,
    define: {
      global: "globalThis",
      "process.env.NODE_ENV": '"production"',
      __PACKAGE_VERSION__: '"benchmark"',
    },
    plugins: [
      {
        name: "fracture-clock",
        setup(b) {
          b.onResolve({ filter: /^\.\/motion-hosts$/ }, () => ({
            path: path.resolve("test/browser/motion-fracture.ts"),
          }));
        },
      },
    ],
  });
  for (const host of ["strip", "panel"]) {
    const report = await runChrome(site, {
      html: () => readFileSync(path.join(site, "motion.html"), "utf8"),
      query: `?host=${host}&rows=${stress ?? 1}&contacts=${contacts}#scene=fracture`,
      webgl: true,
    });
    console.info(report);
  }
}, 120_000);
