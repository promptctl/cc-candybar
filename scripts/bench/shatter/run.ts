import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "shatter-"));
try {
  cpSync("scripts/bar-web/fonts", root, { recursive: true });
  cpSync("src/window-app/panel.css", join(root, "panel.css"));
  writeFileSync(
    join(root, "index.html"),
    `<!doctype html><meta charset=utf-8><link rel="stylesheet" href="panel.css"><body><main></main><script src="bench.js"></script>`,
  );
  await build({
    entryPoints: ["test/browser/shatter-bench.ts"],
    bundle: true,
    tsconfig: "tsconfig.browser.json",
    outfile: join(root, "bench.js"),
    define: {
      "process.env.NODE_ENV": '"production"',
      DRAIN_EACH_FRAME: JSON.stringify(process.argv.includes("--sync")),
      PACED: JSON.stringify(process.argv.includes("--paced")),
    },
  });
  const result = JSON.parse(
    execFileSync("swift", ["scripts/bench/shatter/measure.swift", root], {
      encoding: "utf8",
      timeout: 100_000,
    }),
  );
  if (result.error) throw Error(result.error);
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
