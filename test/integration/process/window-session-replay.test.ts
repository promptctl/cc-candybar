import fs from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { stageWindowReplay } from "../../helpers/stage-window-replay";
import { testDir, untilTestEnds } from "../../helpers/test-end";

const chrome =
  process.env.CHROME_BIN ??
  (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    : "/usr/bin/google-chrome");

const fixturePath = "test/fixtures/window-session.json.gz";
const recordPath = process.env.CANDYBAR_REPLAY_INPUT ?? fixturePath;

// Each replay is a whole headless Chrome process, and the first one on a
// machine also pays Chrome's cold start, whose cost grows with whatever else
// the machine runs.
const replayTestTimeout = 90_000;
jest.setTimeout(replayTestTimeout);

// [LAW:single-enforcer] The one Chrome command line every replay runs, stopped
// only by its test's end. The logged time splits a cold start from a replay.
async function runChrome(root: string, page: string, scale: number) {
  const run = expect.getState().currentConcurrentTestName?.();
  const started = Date.now();
  const result = await untilTestEnds(
    (signal) =>
      promisify(execFile)(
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
        { signal, maxBuffer: 4 * 1024 * 1024 },
      ),
    "the Chrome replay",
  );
  console.info(`headless Chrome run took ${Date.now() - started} ms (${run})`);
  return result;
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

// [LAW:single-enforcer] Keep mutation tests on the same recording codec and
// player as an unmodified capture.
function readRecording(file: string) {
  return JSON.parse(gunzipSync(fs.readFileSync(file)).toString("utf8"));
}

function playModified(capture: ReturnType<typeof readRecording>, css = "") {
  const file = path.join(testDir("ccb-mutated-"), "session.gz");
  fs.writeFileSync(file, gzipSync(JSON.stringify(capture)));
  return play(file, css);
}

type Viewport = [number, number];

function resizeBeforeFittedMenu(
  viewports: (current: Viewport) => [Viewport, ...Viewport[]],
) {
  // [LAW:verifiable-goals] The checked-in recording fixes the spinner phase:
  // its last canvas paint has a different glyph from the last React view.
  const capture = readRecording(fixturePath);
  const at = capture.events.findIndex(
    (event: { kind: string; label?: string }) =>
      event.kind === "checkpoint" && event.label === "fitted-menu",
  );
  if (at < 0) throw Error("The fixture has no fitted-menu checkpoint");
  const checkpoint = capture.events[at];
  const sizes = viewports(checkpoint.viewport);
  const events = sizes.map((viewport) => ({
    kind: "resize",
    surface: checkpoint.surface,
    viewport,
  }));
  capture.events.splice(at, 0, ...events);
  capture.end.events += events.length;
  for (const event of [
    ...capture.frames,
    ...capture.activations,
    ...capture.heights,
  ]) {
    if (event.step > at) event.step += events.length;
  }
  return { capture, firstResize: at + 1, firstSize: sizes[0] };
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
  test.each(["resize", "collapse and restore"])(
    "a %s keeps the last accepted animation sample",
    async (change) => {
      // The replay checks DOM text, clock reads and the full presentation log.
      const { capture } = resizeBeforeFittedMenu((viewport) =>
        change === "resize" ? [viewport] : [[0, 0], viewport],
      );
      const result = await playModified(capture);
      if (!result.ok) throw Error(result.error);
      expect(result.checkpoints).toContain("fitted-menu");
      expect(result.presented).toBe(capture.frames.length);
    },
  );
  test("a resize that cannot fit the accepted sample presents a fresh view before returning", async () => {
    const { capture, firstResize, firstSize } = resizeBeforeFittedMenu(
      ([width, height]) => [[width + 1, height]],
    );
    const [width] = firstSize;
    // Give adjacent glyphs a gap the cell painter cannot represent, only at
    // the resized width. The replay reports the fresh presentation at that
    // event because the original capture still expects the next paint later.
    const result = await playModified(
      capture,
      `@media (width:${width}px) { .paint-glyph { margin-right: 4px } }`,
    );
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(
      new RegExp(`recording event ${firstResize}: frame \\d+\\.step expected`),
    );
  });
  test("a repeated outbound sequence differs at the transport even with the right target", async () => {
    const capture = readRecording(recordPath);
    capture.activations[1].message.sequence =
      capture.activations[0].message.sequence;
    const result = await playModified(capture);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "actions sent to the host.1.message.sequence",
    );
  });
  test("a changed run identifies the first differing frame and field", async () => {
    const capture = readRecording(recordPath);
    capture.frames[0].rows[0].runs[0].fg = "wrong color";
    const result = await playModified(capture);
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
    const capture = readRecording(recordPath);
    const frame = capture.frames.findIndex(
      (frame: { kind: string }) => frame.kind === "paint",
    );
    expect(frame).toBeGreaterThan(0);
    capture.frames[frame].rows[0].runs[0].fg = "wrong palette";
    const result = await playModified(capture);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(
      "frame " + (frame + 1) + ".rows.0.runs.0.fg",
    );
  });
  test("an omitted press cannot reproduce the accepted frame or action history", async () => {
    const capture = readRecording(recordPath);
    const press = capture.events.findIndex(
      (e: { kind: string }) => e.kind === "press",
    );
    expect(press).toBeGreaterThan(0);
    // An unbound button still commits the displayed view. Only the action
    // is absent, so the event and presentation indices remain intact.
    capture.events[press].press.button = 4;
    const result = await playModified(capture);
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
