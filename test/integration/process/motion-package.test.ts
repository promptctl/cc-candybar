import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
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
    execFileSync(program, args, { cwd: site, env, encoding: "utf8", stdio: "pipe" });
  const pkg = path.resolve("packages/motion");
  run("pnpm", "--dir", pkg, "pack", "--out", path.join(site, "motion.tgz"));
  writeFileSync(path.join(site, "package.json"), JSON.stringify({
    type: "module", private: true,
    dependencies: {
      "@promptctl/motion": "file:motion.tgz",
      "@promptctl/rich-js": "0.37.0",
      "@promptctl/go-template-js": "0.17.0",
      "mobx": "7.0.6",
      "esbuild": "0.28.2",
      "typescript": "5.9.3",
    },
  }));
  run("pnpm", "install", "--prefer-offline", "--ignore-scripts", "--no-frozen-lockfile");
  const readme = readFileSync(path.join(site, "node_modules/@promptctl/motion/README.md"), "utf8");
  const block = (language: string) => readme.split("```" + language + "\n")[1]!.split("```")[0]!;
  writeFileSync(path.join(site, "example.ts"), block("ts") + `
    export * as api from "@promptctl/motion";
    export { RichText, FlexStrip, ColorDepth } from "@promptctl/rich-js";
  `);
  run("node_modules/.bin/tsc", "--strict", "--noEmit", "--target", "es2022",
    "--lib", "esnext,dom,dom.iterable", "--module", "esnext", "--moduleResolution", "bundler", "example.ts");
  run("node_modules/.bin/esbuild", "example.ts", "--bundle", "--global-name=caller",
    "--metafile=dependencies.json", "--outfile=app.js");
  const inputs = Object.keys(JSON.parse(readFileSync(path.join(site, "dependencies.json"), "utf8")).inputs);
  expect(inputs.every(file => path.resolve(site, file).startsWith(site + path.sep))).toBe(true);
  return block("html");
}

describeChrome("Packed motion library", () => {
  test("a fitted button carries a live wide glyph, momentum and its current action", async () => {
    const site = testDir("ccb-motion-caller-");
    const example = installConsumer(site);
    buildSync({ entryPoints: ["test/browser/motion.ts"], outfile: path.join(site, "visitor.js"), bundle: true });
    const result = await runChrome(site, {
      html: () => '<!doctype html><meta charset="utf-8"><body style="margin:0">' + example +
        '<script src="app.js"></script><script src="visitor.js"></script>',
      query: "", size: { width: 1280, height: 700 }, webgl: true,
    });
    expect(result).toBe("live material");
  }, 90_000);
});
