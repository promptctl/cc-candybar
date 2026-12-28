import { buildSync } from "esbuild";
import { cpSync } from "node:fs";
import path from "node:path";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

describeChrome("Shatter fidelity", () => {
  test("the v2 render preserves the prototype's motion, lighting and footprint on every exit and entrance", async () => {
    const site = testDir("ccb-shatter-fidelity-");
    buildSync({
      entryPoints: ["test/browser/shatter-fidelity.ts"],
      tsconfig: "tsconfig.browser.json",
      bundle: true,
      outfile: path.join(site, "compare.js"),
      define: { "process.env.NODE_ENV": '"production"' },
    });
    cpSync("scripts/bar-web/fonts", site, { recursive: true });
    const report = JSON.parse(
      await runChrome(site, {
        html: () =>
          '<meta charset="utf-8"><link rel="stylesheet" href="fonts.css"><body><script src="compare.js"></script>',
        query: "",
        size: { width: 1024, height: 720 },
        webgl: true,
      }),
    );
    type Frame = {
      error: number;
      time: number;
      area: number;
      brightness: number;
    };
    const frames: Frame[] = report.physical;
    expect(frames.length).toBeGreaterThanOrEqual(30);
    // The two solvers differ after impacts. Compare illuminated pixels
    // instead of scoring the empty sky, with tighter checks at rest.
    for (const frame of frames) {
      expect(frame.area).toBeGreaterThan(5000);
      expect(frame.error).toBeLessThan(frame.time === 0 ? 0.02 : 0.16);
      expect(Math.abs(1 - frame.brightness)).toBeLessThan(0.12);
    }
    expect(
      frames.reduce((sum, f) => sum + f.error, 0) / frames.length,
    ).toBeLessThan(0.075);
    const surfaces: Array<{
      measurements: Frame[];
      changes: Array<{ style: string; phase: string; error: number }>;
    }> = report.surfaces;
    expect(surfaces).toHaveLength(5);
    for (const { measurements, changes } of surfaces) {
      expect(changes.map(({ phase }) => phase)).toEqual(["exit", "entry"]);
      for (const { style, phase, error } of changes) {
        if (!(error < 0.5))
          throw Error(`${style} ${phase} motion error ${error}`);
      }
      for (const frame of measurements) {
        expect(frame.area).toBeGreaterThan(100);
        expect(frame.error).toBeLessThan(0.09);
        expect(Math.abs(1 - frame.brightness)).toBeLessThan(0.12);
      }
    }
  }, 60_000);
});

test("the live effect builds on CandyMotion v2 without the prototype or the old engine solver", () => {
  const inputs = Object.keys(
    buildSync({
      entryPoints: [
        "src/window-app/shatter-motion.ts",
        "src/window-app/shatter-view.ts",
        "src/window-app/shatter-art.ts",
      ],
      tsconfig: "tsconfig.browser.json",
      bundle: true,
      write: false,
      outdir: "out",
      metafile: true,
    }).metafile.inputs,
  );
  expect(inputs).toContain("packages/motion-v2/src/transport.ts");
  expect(inputs).toContain("packages/motion-v2/src/plane.ts");
  expect(inputs).not.toContain("packages/motion-v2/src/rapier.ts");
  expect(
    inputs.filter((file) =>
      /^(site\/|src\/render\/shatter\/|packages\/motion\/)/.test(file),
    ),
  ).toEqual([]);
});
