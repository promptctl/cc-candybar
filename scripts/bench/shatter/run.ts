import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    sync: { type: "boolean", default: false },
    paced: { type: "boolean", default: false },
    styles: { type: "boolean" },
    pair: { type: "string" },
  },
});
if (values.styles && values.pair !== undefined)
  throw Error("Choose either --styles or --pair exit:entry");
const timeout = values.styles ? 300 : 90;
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
      DRAIN_EACH_FRAME: JSON.stringify(values.sync),
      PACED: JSON.stringify(values.paced),
      PAIR: JSON.stringify(
        values.styles ? null : (values.pair ?? "shatter:assemble"),
      ),
    },
  });
  const result = JSON.parse(
    execFileSync(
      "swift",
      ["scripts/bench/shatter/measure.swift", root, String(timeout)],
      { encoding: "utf8", timeout: (timeout + 10) * 1000 },
    ),
  );
  if (result.error) throw Error(result.error);
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
