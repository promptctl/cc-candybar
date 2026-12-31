import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import assert from "node:assert/strict";

export function verifyBrowserExamples(cwd, report) {
  const chrome = [
    process.env.CANDYMOTION_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].find((path) => path && existsSync(path));
  if (!chrome) {
    report(
      "Chrome unavailable; run the bundled terminal-browser example with CANDYMOTION_CHROME set.",
    );
    return;
  }
  const output = buildSync({
    entryPoints: [join(cwd, "example/terminal-browser.js")],
    bundle: true,
    format: "iife",
    globalName: "terminal",
    write: false,
  }).outputFiles[0];
  assert.ok(output);
  const script = output.text;
  const keyboard = buildSync({
    entryPoints: [join(cwd, "example/action-keyboard.js")],
    bundle: true,
    format: "iife",
    globalName: "keyboard",
    write: false,
  }).outputFiles[0];
  assert.ok(keyboard);
  const font = readFileSync(
    join(cwd, "example/fonts/space-grotesk-latin.woff2"),
  ).toString("base64");
  const page = join(cwd, "terminal-font.html");
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><pre id="result">pending</pre>
<script>${script}</script><script>${keyboard.text}</script><script>
terminal.checkTerminalFont("data:font/woff2;base64,${font}").then(
  value => { value.keyboard=keyboard.checkActionKeyboard(); document.querySelector("#result").textContent=JSON.stringify(value); },
  error => { document.querySelector("#result").textContent="ERROR "+error.stack; }
);
</script>`,
  );
  const html = execFileSync(
    chrome,
    [
      "--headless",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--no-first-run",
      "--no-default-browser-check",
      "--user-data-dir=" + join(cwd, "chrome-profile"),
      "--virtual-time-budget=5000",
      "--dump-dom",
      pathToFileURL(page).href,
    ],
    {
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const result = html.match(/<pre id="result">([^<]*)<\/pre>/)?.[1];
  assert.ok(
    result && result.startsWith("{"),
    "real font probe failed: " + result,
  );
  const value = JSON.parse(result);
  assert.equal(value.font, "Signal Space");
  assert.equal(value.fallback, "sans-serif");
  assert.deepEqual(value.columns, [0, 1, 2, 3, 4]);
  assert.deepEqual(value.keyboard, {
    focus: true,
    keyboard: 1,
    accessibility: 1,
  });
}
