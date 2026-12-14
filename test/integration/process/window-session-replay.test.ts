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

// Each replay is one headless Chrome process: launch, page, dump. A warm run
// on CI takes about 6.5 s, test included. The first run on a runner also pays the machine's cold
// start, which is the probable cause of a CI timeout in the first test (the
// failed attempt took 70.8 s against 43.4 s for the rerun), but that cause is
// unproven. The time each run logs below is how it gets confirmed.
const chromeRunDeadline = 60_000;
// The Chrome run deadline plus room to stage the page and check the result, so a
// slow Chrome fails with its own error rather than as a test timeout.
const replayTestBudget = chromeRunDeadline + 15_000;
jest.setTimeout(replayTestBudget);

// [LAW:single-enforcer] The one Chrome command line and the one deadline
// every replay runs under.
async function runChrome(root: string, page: string, scale: number) {
  const started = Date.now();
  try {
    return await promisify(execFile)(
      chrome,
      [
        "--headless",
        "--force-device-scale-factor=" + scale,
        "--disable-gpu",
        "--user-data-dir=" + path.join(root, "profile"),
        "--virtual-time-budget=20000",
        "--dump-dom",
        page,
      ],
      { timeout: chromeRunDeadline, maxBuffer: 4 * 1024 * 1024 },
    );
  } catch (cause) {
    const killed = (cause as { killed?: boolean }).killed;
    throw Error(
      killed
        ? `headless Chrome run exceeded ${chromeRunDeadline} ms (${expect.getState().currentTestName})`
        : `headless Chrome (${chrome}) failed after ${Date.now() - started} ms`,
      { cause },
    );
  } finally {
    console.info(
      `headless Chrome run took ${Date.now() - started} ms (${expect.getState().currentTestName})`,
    );
  }
}

async function play(recording: string, css = "", scale = 1) {
  const root = testDir("ccb-chrome-");
  const file = stageWindowReplay(path.join(root, "page"), recording);
  if (css) fs.appendFileSync(path.join(root, "page/panel.css"), css);
  const { stdout } = await runChrome(root, pathToFileURL(file).href, scale);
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
      "pointer-trail",
      "narrow-pending",
      "recovered",
      "fitted-menu",
    ]);
    expect(result.activations).toHaveLength(2);
  });
  test("the fitted palette and row heights also agree at double display scale", async () => {
    const result = await play(recordPath, "", 2);
    if (!result.ok) throw Error(result.error);
    expect(result.checkpoints).toContain("fitted-menu");
  });
  test("a repeated outbound sequence differs at the transport even with the right target", async () => {
    const capture = JSON.parse(
      gunzipSync(fs.readFileSync(recordPath)).toString("utf8"),
    );
    capture.activations[1].message.sequence =
      capture.activations[0].message.sequence;
    const file = path.join(testDir("ccb-sequence-"), "session.gz");
    fs.writeFileSync(file, gzipSync(JSON.stringify(capture)));
    const result = await play(file);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "actions sent to the host.1.message.sequence",
    );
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
  test("a clipped menu fails even when the requested line height matches", async () => {
    const result = await play(
      recordPath,
      "@media (height:80px){main .row {height:16px !important}}",
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/final menu rows do not fit|rowHeights/);
  });
  test("a wrong accepted local color paint cannot pass as a fitted view", async () => {
    const capture = JSON.parse(
      gunzipSync(fs.readFileSync(recordPath)).toString("utf8"),
    );
    const frame = capture.frames.findIndex(
      (frame: { kind: string }) => frame.kind === "paint",
    );
    expect(frame).toBeGreaterThan(0);
    capture.frames[frame].rows[0].runs[0].fg = "wrong palette";
    const file = path.join(testDir("ccb-mutated-"), "session.gz");
    fs.writeFileSync(file, gzipSync(JSON.stringify(capture)));
    const result = await play(file);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "frame " + (frame + 1) + ".rows.0.runs.0.fg",
    );
  });
  test("an omitted press cannot reproduce the accepted frame or action history", async () => {
    const capture = JSON.parse(
      gunzipSync(fs.readFileSync(recordPath)).toString("utf8"),
    );
    const press = capture.events.findIndex(
      (e: { kind: string }) => e.kind === "press",
    );
    expect(press).toBeGreaterThan(0);
    // An unbound button still commits the displayed view. Only the action
    // is absent, so the event and presentation indices remain intact.
    capture.events[press].press.button = 4;
    const file = path.join(testDir("ccb-mutated-"), "session.gz");
    fs.writeFileSync(file, gzipSync(JSON.stringify(capture)));
    const result = await play(file);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/end.activations|actions sent to the host/);
  });
});

const checkpoint = process.env.CANDYBAR_CHECKPOINT_DIR;
if (checkpoint) {
  test("the successor view cannot present its sibling's DOM", async () => {
    const recording = JSON.parse(
      gunzipSync(
        fs.readFileSync(path.join(checkpoint, "after-quit.json.gz")),
      ).toString("utf8"),
    );
    interface RecordedFrame {
      session: string;
      dom: Array<Array<{ text: string }>>;
    }
    const frames: RecordedFrame[] = recording.frames;
    const sibling = frames.find(
      (f) =>
        f.session === "sibling" &&
        f.dom.flat().some((r) => r.text.includes("sibling-only")),
    );
    const successor = frames.find(
      (f) =>
        f.session === "after-clear" &&
        f.dom.flat().some((r) => r.text.includes("successor-only")),
    );
    if (!successor) throw Error("Missing updated successor frame");
    if (sibling) {
      successor.dom = sibling.dom;
    } else {
      // The native checkpoint verifies both children's text, but a fully
      // obscured sibling has no accepted DOM to copy. Require that exact
      // state and inject its marker into the presented window instead.
      interface Command {
        kind: string;
        session?: string;
        state?: string;
        reason?: string;
      }
      const events: Array<{ kind: string; command?: Command }> =
        recording.events;
      const states = events
        .filter((event) => event.kind === "command")
        .map((event) => event.command)
        .filter((c) => c?.kind === "panelState" && c.session === "sibling");
      expect(states.at(-1)).toMatchObject({
        state: "hidden",
        reason: "Panel is fully obscured",
      });
      expect(frames.some((f) => f.session === "sibling")).toBe(false);
      const marker = successor.dom
        .flat()
        .find((r) => r.text.includes("successor-only"));
      if (!marker) throw Error("Missing successor marker");
      marker.text = marker.text.replace("successor-only", "sibling-only");
    }
    const file = path.join(testDir("ccb-sibling-dom-"), "session.gz");
    fs.writeFileSync(file, gzipSync(JSON.stringify(recording)));
    const result = await play(file);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "frame " + (frames.indexOf(successor) + 1) + ".dom",
    );
  });
  test.each(["before-detach", "after-quit"])(
    "the captured native window replays through %s",
    async (label) => {
      const result = await play(path.join(checkpoint, label + ".json.gz"));
      if (!result.ok) throw Error(result.error);
      expect(result.checkpoints).toContain(label);
      expect(result.presented).toBeGreaterThan(0);
    },
  );
}
