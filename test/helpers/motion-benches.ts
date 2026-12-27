import { build } from "esbuild";
import path from "node:path";

export async function driveBenches(
  site: string,
  script: "motion-fracture" | "motion-spacing",
) {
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
            path: path.resolve(`test/browser/${script}.ts`),
          }));
        },
      },
    ],
  });
}
