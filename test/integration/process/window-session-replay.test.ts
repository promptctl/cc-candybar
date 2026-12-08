import fs from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { stageWindowReplay } from "../../helpers/stage-window-replay";
import { testDir } from "../../helpers/test-end";

const chrome =
  process.env.CHROME_BIN ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");

const recordPath =
  process.env.CANDYBAR_REPLAY_INPUT ?? "test/fixtures/window-session.json.gz";

async function play(recording: string) {
  const root = testDir("ccb-chrome-");
  const file = stageWindowReplay(path.join(root, "page"), recording);
  const { stdout } = await promisify(execFile)(
    chrome,
    [
      "--headless",
      "--disable-gpu",
      "--allow-file-access-from-files",
      "--user-data-dir=" + path.join(root, "profile"),
      "--virtual-time-budget=20000",
      "--dump-dom",
      pathToFileURL(file).href,
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const output = /<output[^>]*>(.*?)<\/output>/s.exec(stdout)?.[1];
  if (!output)
    throw Error("Chrome returned no replay result: " + stdout.slice(-800));
  const result = JSON.parse(
    output
      .replaceAll("&quot;", '"')
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&"),
  );
  return result;
}

(process.env.CHROME_BIN || process.env.CI || fs.existsSync(chrome)
  ? describe
  : describe.skip)("Chrome window replay", () => {
  test("the recorded native window plays its accepted frames without a host", async () => {
    const result = await play(recordPath);
    if (!result.ok) throw Error(result.error);
    expect(result.checkpoints).toEqual([
      "narrow-ready",
      "narrow-pending",
      "recovered",
      "fitted-menu",
    ]);
    expect(result.activations).toHaveLength(2);
  });
  test("a changed run identifies the first differing frame and field", async () => {
    const capture = JSON.parse(
      gunzipSync(fs.readFileSync(recordPath)).toString("utf8"),
    );
    capture.frames[0].rows[0].runs[0].fg = "wrong color";
    const file = path.join(testDir("ccb-mutated-"), "session.gz");
    fs.writeFileSync(file, gzipSync(JSON.stringify(capture)));
    const result = await play(file);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("frame 1.rows.0.runs.0.fg");
  });
  test("an omitted press cannot reproduce the accepted frame or action history", async () => {
    const capture = JSON.parse(
      gunzipSync(fs.readFileSync(recordPath)).toString("utf8"),
    );
    const press = capture.events.findIndex(
      (e: { kind: string }) => e.kind === "press",
    );
    expect(press).toBeGreaterThan(0);
    capture.events.splice(press, 1);
    const file = path.join(testDir("ccb-mutated-"), "session.gz");
    fs.writeFileSync(file, gzipSync(JSON.stringify(capture)));
    const result = await play(file);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/recording event/);
  });
});
