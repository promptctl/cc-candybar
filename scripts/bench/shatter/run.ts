import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    hz: { type: "string", default: "120" },
    sync: { type: "boolean", default: false },
    display: { type: "boolean", default: false },
    paced: { type: "boolean", default: false },
    styles: { type: "boolean" },
    pair: { type: "string" },
  },
});
if (values.hz !== "60" && values.hz !== "120")
  throw Error("Expected --hz 60 or --hz 120");
if (values.display && (values.paced || values.hz !== "120"))
  throw Error(
    "--display uses the native 120 Hz request instead of --paced or --hz 60",
  );
if (values.styles && values.pair !== undefined)
  throw Error("Choose either --styles or --pair exit:entry");
const timeout = values.styles ? 300 : 90;
const root = mkdtempSync(join(tmpdir(), "shatter-"));
try {
  cpSync("scripts/bar-web/fonts", root, { recursive: true });
  cpSync("src/window-app/panel.css", join(root, "panel.css"));
  cpSync("src/window-app/pointer.css", join(root, "pointer.css"));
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
      TARGET_HZ: values.hz,
      DRAIN_EACH_FRAME: JSON.stringify(values.sync),
      PACED: JSON.stringify(values.paced),
      DISPLAY: JSON.stringify(values.display),
      PAIR: JSON.stringify(
        values.styles ? null : (values.pair ?? "shatter:assemble"),
      ),
    },
  });
  const entry = join(root, "main.swift");
  const measure = join(root, "measure");
  cpSync("scripts/bench/shatter/measure.swift", entry);
  execFileSync("swiftc", [
    entry,
    "bar-window-native/PanelRefresh.swift",
    "-o",
    measure,
  ]);
  const result = JSON.parse(
    execFileSync(
      measure,
      [root, String(timeout), ...(values.display ? ["--display"] : [])],
      {
        encoding: "utf8",
        timeout: (timeout + 10) * 1000,
        maxBuffer: 4 * 1024 * 1024,
      },
    ),
  );
  if (result.error) throw Error(result.error);
  console.log(JSON.stringify(result, null, 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
