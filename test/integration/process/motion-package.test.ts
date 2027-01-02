import { execFileSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildSync } from "esbuild";
import { shellEnvironment } from "../../../scripts/lib/shell";
import { describeChrome, runChrome } from "../../helpers/chrome-replay";
import { testDir } from "../../helpers/test-end";

// [LAW:behavior-not-structure] Start from the archive a caller can install.
// Both the public type check and the browser bundle resolve outside the repo.
function installConsumer(site: string) {
  const env = shellEnvironment(process.env);
  const run = (program: string, ...args: string[]) =>
    execFileSync(program, args, {
      cwd: site,
      env,
      encoding: "utf8",
      stdio: "pipe",
    });
  const pkg = path.resolve("packages/motion");
  run("pnpm", "--dir", pkg, "pack", "--out", path.join(site, "motion.tgz"));
  // Use the tested workspace versions without giving the consumer access
  // to its node_modules or development-only dependencies.
  const versions = Object.fromEntries(
    [
      "@promptctl/rich-js",
      "@promptctl/go-template-js",
      "mobx",
      "typescript",
      "esbuild",
      "react",
      "react-dom",
      "@types/react",
      "@types/react-dom",
    ].map((name) => {
      const manifest = JSON.parse(
        readFileSync(path.join("node_modules", name, "package.json"), "utf8"),
      );
      return [name, manifest.version];
    }),
  );
  writeFileSync(
    path.join(site, "package.json"),
    JSON.stringify({
      type: "module",
      private: true,
      dependencies: {
        "@promptctl/motion": "file:motion.tgz",
        ...versions,
      },
    }),
  );
  run(
    "pnpm",
    "install",
    "--prefer-offline",
    "--ignore-scripts",
    "--no-frozen-lockfile",
  );
  const exampleRoot = path.join(site, "example");
  cpSync(
    path.join(site, "node_modules/@promptctl/motion/example"),
    exampleRoot,
    { recursive: true },
  );
  cpSync("test/browser/motion-consumer.tsx", path.join(site, "consumer.tsx"));
  run(
    "node_modules/.bin/tsc",
    "--strict",
    "--noEmit",
    "--target",
    "es2022",
    "--lib",
    "esnext,dom,dom.iterable",
    "--module",
    "esnext",
    "--moduleResolution",
    "bundler",
    "--jsx",
    "react-jsx",
    "consumer.tsx",
    "example/release.ts",
  );
  run(
    "node_modules/.bin/esbuild",
    "example/release.ts",
    "--bundle",
    "--jsx=automatic",
    "--format=esm",
    "--outfile=example/release.js",
  );
  run(
    "node_modules/.bin/esbuild",
    "consumer.tsx",
    "--bundle",
    "--jsx=automatic",
    "--global-name=caller",
    "--metafile=dependencies.json",
    "--outfile=app.js",
  );
  const inputs = Object.keys(
    JSON.parse(readFileSync(path.join(site, "dependencies.json"), "utf8"))
      .inputs,
  );
  expect(
    inputs.every((file) =>
      path.resolve(site, file).startsWith(site + path.sep),
    ),
  ).toBe(true);
  return `<div id="job"><button type="button">Build</button></div>
<style>
  #job { position: relative; width: 320px; height: 96px; touch-action: none }
  #job:focus-within { outline: 2px solid royalblue }
  #job[data-motion-presented] > button { opacity: 0; pointer-events: none }
  .release { position: relative; width: 600px; height: 168px }
  .release > div { display: flex; flex-wrap: wrap; align-items: flex-start }
  .release button {
    appearance: none; border: 0; border-radius: 0; padding: 8px 16px;
    font: 16px/24px monospace; color: white; background: #46367c; white-space: pre;
  }
  .release[data-motion-presented] > div { opacity: 0; pointer-events: none }
</style>`;
}

describeChrome("Packed motion library", () => {
  // The timeout covers packing, a fresh install, strict tsc and two cold
  // Chrome sessions. CI renders both sessions with software WebGL.
  test("a fitted button carries a live wide glyph, momentum and its current action", async () => {
    const site = testDir("ccb-motion-caller-");
    const example = installConsumer(site);
    buildSync({
      entryPoints: ["test/browser/motion.ts"],
      outfile: path.join(site, "visitor.js"),
      bundle: true,
    });
    const result = await runChrome(site, {
      html: () =>
        '<!doctype html><meta charset="utf-8"><body style="margin:0">' +
        example +
        '<script src="app.js"></script><script src="visitor.js"></script>',
      query: "",
      size: { width: 1280, height: 700 },
      webgl: true,
    });
    expect(result).toBe("live material");
    const release = path.join(site, "example");
    buildSync({
      entryPoints: ["test/browser/motion-rehearsal.ts"],
      outfile: path.join(release, "visitor.js"),
      bundle: true,
    });
    const rehearsal = await runChrome(release, {
      html: () =>
        readFileSync(path.join(release, "release.html"), "utf8").replace(
          "</body>",
          '<script src="visitor.js"></script></body>',
        ),
      query: "",
      size: { width: 1280, height: 940 },
      webgl: true,
    });
    expect(rehearsal).toBe("independent histories");
  }, 120_000);
});
