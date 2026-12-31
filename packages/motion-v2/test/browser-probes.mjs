import process from "node:process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import assert from "node:assert/strict";

export function verifyBrowserExamples(cwd, report) {
  const trace = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import {proofSheet} from "./example/rapier-proof-sheet.js"; console.log(JSON.stringify(proofSheet()));',
      ],
      { cwd, encoding: "utf8" },
    ),
  );
  const rgb = ({ r, g, b }) => [r, g, b];
  for (const [view, gain, lit, tone] of [
    [trace.left[1], 0.5, [1, 0.5, 0], [0.5, 1 / 3, 0]],
    [trace.right[0], 1, [2, 1, 0], [2 / 3, 0.5, 0]],
  ]) {
    assert.deepEqual(rgb(view.scene), [2, 1, 0]);
    assert.equal(view.gain, gain);
    assert.deepEqual(rgb(view.lit), lit);
    assert.deepEqual(rgb(view.mapped), tone);
  }
  const chrome = [
    process.env.CANDYMOTION_CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].find((path) => path && existsSync(path));
  if (!chrome) {
    report(
      "Chrome unavailable; set CANDYMOTION_CHROME to run the font, exposure and keyboard browser probes.",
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
  const font = (name) =>
    "data:font/woff2;base64," +
    readFileSync(join(cwd, "example/fonts", name)).toString("base64");
  const page = join(cwd, "terminal-font.html");
  writeFileSync(
    page,
    `<!doctype html><meta charset="utf-8"><pre id="result">pending</pre>
<script>${script}</script><script>${keyboard.text}</script><script>
terminal.checkTerminalFont("${font("space-grotesk-latin.woff2")}", "${font("signal-jie.woff2")}",${JSON.stringify(trace)}).then(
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
    "browser examples failed: " + result,
  );
  const value = JSON.parse(result);
  const { windows, edges, coverage, proof, replacement } = value.print;
  const dim = [188, 156, 0, 255],
    bright = [213, 188, 0, 255],
    black = [0, 0, 0, 255];
  assert.deepEqual(windows, [
    [bright, dim, black, dim, dim, dim, black, dim, dim, dim],
    [bright, bright],
  ]);
  assert.deepEqual(proof, black);
  assert.deepEqual(replacement, dim);
  // Independent prediction for a partially covered, half-opaque stroke.
  const weight = coverage / 510;
  for (const ground of [0, 1]) {
    const { counter, edge } = edges[ground];
    assert.deepEqual(counter, [ground * 255, ground * 255, ground * 255, 255]);
    for (const [i, channel] of [0.5, 1 / 3, 0].entries()) {
      const linear = channel * weight + ground * (1 - weight);
      const expected =
        255 * (linear === 0 ? 0 : 1.055 * linear ** (1 / 2.4) - 0.055);
      assert.ok(Math.abs(expected - edge[i]) <= 0.5);
    }
  }
  report("Installed print readback " + JSON.stringify(value.print));
  assert.equal(value.font, "Signal Space");
  assert.equal(value.fallback, "Signal Jie");
  assert.equal(value.wide.advance, 13);
  assert.equal(value.wide.baseline, 12);
  const { x, y, width, height } = value.wide.bounds;
  assert.ok(x >= 32 && x <= 33 && x + width >= 45 && x + width <= 48);
  assert.ok(y > 0 && y <= 2 && y + height >= 13 && y + height <= 16);
  assert.deepEqual(value.columns, [0, 1, 2, 3, 4]);
  assert.deepEqual(value.keyboard, {
    focus: true,
    keyboard: 1,
    accessibility: 1,
  });
}
