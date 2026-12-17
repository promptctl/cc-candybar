import { PER_RENDERER } from "../../../src/config/globals-fields";
import { createHash } from "node:crypto";
import { processes, gpuBusy } from "./resources";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { BUNDLE, requireCurrentBundle } from "../environment";
import { startDaemonWithEnv } from "../../lib/daemon/isolated";
import { daemonArgs } from "../../../src/daemon/acquire";
import { PARENT_PID_ENV } from "../../../src/daemon/parent-watchdog";
import { ALL_GESTURES, HOVER } from "../../../src/click/gesture";
import { isBarLink } from "../../../src/click/wire";
import {
  DOOR_CLOSE_GLYPH,
  DOOR_GLYPH,
} from "../../../src/config/disclosure";
import {
  CLOSING_FLASH_SECONDS,
  MENU_TIMEOUT_DEFAULT,
  MENU_TIMEOUT_RANGE,
} from "../../../src/config/menu-timeout";
import { sendClick } from "../../lib/daemon/requests";
import { TAB_LABEL } from "../../../src/config/menu-places";
import {
  Presentation,
  readNativeMessage,
} from "../../../src/bar-window/presentation";
import {
  openFrameStream,
  type FrameStream,
} from "../../../src/daemon/client-frames";
import { PROTOCOL_VERSION } from "../../../src/daemon/foundations/protocol";
import { LOOP_NAMES } from "../../../src/themes/policy";
import { BAR_SESSION_ID } from "../../lib/hook-data";
import { atBarStop, startBar } from "../../lib/drive-bar";
import { endpointOf, sendDaemonRequest } from "../../lib/daemon/wire";
import { shellEnvironment } from "../../lib/shell";

const [scratch, output, duration] = process.argv.slice(2);
if (
  !scratch ||
  !output ||
  !duration ||
  !Number.isFinite(+duration) ||
  +duration < 1
)
  throw new Error(
    "expected scratch directory, results directory and positive duration in seconds",
  );
const cases = [
  { name: "closed", menu: false, effect: "none" },
  { name: "open", menu: true, effect: "none" },
  { name: "wheel", menu: true, effect: "wheel" },
  { name: "two", menu: true, effect: "wheel+sparkle" },
  { name: "four", menu: true, effect: "shimmer+pulse+sparkle+wheel" },
  { name: "all", menu: true, effect: LOOP_NAMES.join("+") },
];
const now = () => Number(process.hrtime.bigint()) / 1e6;

async function runCase(
  root: string,
  result: string,
  fixture: (typeof cases)[number],
  seconds: number,
) {
  const dir = path.join(result, fixture.name);
  // Allow time for cold actions and the settled interval before the first
  // closing flash. The report also checks the view through the interval.
  const menuTimeout = Math.max(
    MENU_TIMEOUT_DEFAULT,
    Math.ceil(
      (seconds + CLOSING_FLASH_SECONDS + 15) / MENU_TIMEOUT_RANGE.step,
    ) * MENU_TIMEOUT_RANGE.step,
  );
  if (menuTimeout > MENU_TIMEOUT_RANGE.max)
    throw new Error("measurement exceeds the supported open-menu timeout");
  fs.mkdirSync(dir);
  const config = path.join(dir, "config.json");
  fs.writeFileSync(
    config,
    JSON.stringify({
      globals: {
        menuTimeout,
        renderer: "web",
        [PER_RENDERER.animationSpeed.key("web")]: "20x",
        effect: fixture.name === "wheel" ? "none" : fixture.effect,
        [PER_RENDERER.transitions.key("web")]: false,
      },
    }),
  );
  const alreadyRunning = new Set((await processes([])).map((row) => row.pid));
  let socket = "";
  const bar = await startBar(
    {
      width: 146,
      rows: 36,
      config,
      cwd: root,
      ssh: false,
      shell: shellEnvironment(process.env),
    },
    async (isolated) => {
      socket = isolated.sockPath;
      const env = {
        ...isolated.env,
        [PARENT_PID_ENV]: String(process.pid),
        CANDYBAR_BENCH_DIR: dir,
        NODE_OPTIONS:
          "--require " +
          JSON.stringify(
            path.resolve("scripts/bench/visible-window/process-sample.cjs"),
          ),
      };
      const daemon = await startDaemonWithEnv(
        env,
        async () => ({ release() {} }),
        AbortSignal.timeout(12000),
        (shell) => ({ bin: process.execPath, args: daemonArgs(BUNDLE, shell) }),
      );
      return {
        target: daemon.sockPath,
        removeDirectories: atBarStop,
        stop: async () => {
          await daemon.stop("SIGTERM");
        },
      };
    },
  );
  const trace = fs.openSync(path.join(dir, "trace.jsonl"), "wx");
  const log = (data: Record<string, unknown>) =>
    fs.writeSync(trace, JSON.stringify({ ...data, receivedMs: now() }) + "\n");
  let stream: FrameStream | undefined;
  const panel = spawn(
    path.join(root, "panel"),
    [
      path.join(root, "page/index.html"),
      path.join(root, fixture.name + ".lock"),
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: panel.stdout });
  const stop = new AbortController();
  let closing = false;
  let ready = false;
  let acknowledged = 0;
  let lastSent = 0;
  let visible = 0;
  let capturePid: number | undefined;
  let sampling = false;
  let visibleDuringSample = 0;
  let offered = 0;
  let view = "closed";
  let acknowledgedView = "";
  let lastVisibleRevision = 0;
  let click: "idle" | "issued" | "sent" | "accepted" = "idle";
  const sentViews = new Map<number, string>();
  let nextColourSample = 0;
  let lastColours = "";
  let unavailable: string | undefined;
  const ended = new Promise<void>((resolve, reject) => {
    panel.once("error", (error) => {
      stop.abort(error);
      reject(error);
    });
    panel.once("close", (code, signal) => {
      if (code === 0 && closing) resolve();
      else {
        const error = new Error("native panel ended: " + (signal ?? code));
        stop.abort(error);
        reject(error);
      }
    });
  });
  // The event also aborts startup/waits immediately. Teardown awaits its exit.
  void ended.catch(() => {});
  panel.stdin.on("error", (error) => stop.abort(error));
  const presentation = new Presentation((message) => {
    const line = JSON.stringify(message) + "\n";
    lastSent = Number(message.revision);
    sentViews.set(lastSent, view);
    log({
      kind: "send",
      revision: lastSent,
      offer: offered,
      view,
      bytes: Buffer.byteLength(line),
    });
    panel.stdin.write(line);
  });
  lines.on("line", (line) => {
    try {
      const raw = JSON.parse(line);
      log(raw);
      switch (raw.kind) {
        case "compositor":
          if (
            Number.isSafeInteger(raw.revision) &&
            raw.revision > 0 &&
            raw.revision <= lastSent
          ) {
            if (sampling && raw.revision > lastVisibleRevision)
              visibleDuringSample++;
            lastVisibleRevision = raw.revision;
            visible++;
          }
          return;
        case "captureUnavailable":
          unavailable = String(raw.reason);
          return;
        case "display":
          return;
        case "captureStarted":
          capturePid = raw.pid;
          return;
        case "displayLink":
        case "raf":
          return;
      }
      const event = readNativeMessage(line);
      if (event.kind === "press") {
        const link = presentation.link(event);
        if (click !== "issued" || !link || !isBarLink(link))
          throw new Error("unexpected benchmark gesture");
        click = "sent";
        void sendClick(socket, link, AbortSignal.timeout(12000))
          .then((result) => {
            if (!result.ok) throw new Error(result.error);
            click = "accepted";
            log({ kind: "clickAccepted", revision: event.revision });
          })
          .catch((error) => stop.abort(error));
      }
      if (event.kind === "ready") ready = true;
      if (event.kind === "unavailable") throw new Error(event.reason);
      if (event.kind === "presented") {
        acknowledgedView = sentViews.get(event.revision) ?? "";
        sentViews.delete(event.revision);
        presentation.presented(event.revision);
        acknowledged++;
      }
    } catch (error) {
      stop.abort(error);
    }
  });
  async function until(test: () => boolean, what: string) {
    const deadline = now() + 12_000;
    while (!test()) {
      stop.signal.throwIfAborted();
      if (now() > deadline) throw new Error("timed out awaiting " + what);
      await delay(10, undefined, { signal: stop.signal });
    }
  }
  async function stats() {
    const answer = await sendDaemonRequest(socket, {
      v: PROTOCOL_VERSION,
      kind: "stats",
    });
    if (!answer.ok || !("stats" in answer))
      throw new Error("missing daemon stats");
    return answer.stats;
  }
  try {
    await until(() => ready, "native window geometry");
    await bar.render();
    stream = openFrameStream(
      socket,
      BAR_SESSION_ID,
      "window",
      (response, bytes) => {
        if (!response.ok || !("frame" in response))
          throw new Error(
            "window feed returned no frame: " +
              JSON.stringify(response).slice(0, 160),
          );
        const rows = response.frame.rows;
        offered++;
        const text = rows.map((row) =>
          row.runs.map((run) => run.text).join(""),
        );
        const picker = text.find(
          (line) =>
            line.includes("shimmer") &&
            line.includes("sparkle") &&
            line.includes("wheel"),
        );
        if (picker)
          view = picker.includes("☑ 1 wheel") ? "wheel-selected" : "picker";
        else if (
          text.some(
            (line) => line.includes("effect") && line.includes("endcaps"),
          )
        )
          view = "look";
        else if (text.some((line) => line.includes(TAB_LABEL.look)))
          view = "menu";
        else view = "closed";
        let colours: string | undefined;
        // Hash every offer until sampling starts, so a same-view cold
        // action can name the colours it started from (bwr.tuz).
        if (!sampling || now() >= nextColourSample) {
          const hash = createHash("sha256");
          for (const row of rows)
            for (const run of row.runs)
              hash.update(JSON.stringify([run.fg, run.bg]));
          colours = hash.digest("hex");
          lastColours = colours;
          nextColourSample = now() + 250;
        }
        log({
          kind: "offer",
          offer: offered,
          view,
          colours,
          bytes,
          rows: rows.length,
          runs: rows.reduce((sum, row) => sum + row.runs.length, 0),
        });
        presentation.offer(response.frame);
      },
      (end) => {
        if (!closing)
          stop.abort(new Error("window feed ended: " + JSON.stringify(end)));
      },
      {
        id: "visible-window-bench",
        gestures: [...ALL_GESTURES, HOVER],
        hover: null,
      },
    );
    await until(() => acknowledged > 0, "first production frame");
    await until(
      () => visible > 0 || unavailable !== undefined,
      "compositor capture readiness",
    );
    if (fixture.menu) {
      for (const [label, expected] of [
        [DOOR_GLYPH, "menu"],
        [TAB_LABEL.look, "look"],
        ...(fixture.name === "wheel"
          ? [
              ["✨ effect", "picker"],
              ["☐ wheel", "wheel-selected"],
              ["✨ effect", "look"],
            ]
          : []),
        // Re-show: close the door and open it again, so the second opening
        // is measured as its own cold action (bwr.tuz). End back on the
        // Look tab, the view the sampling phase expects to hold.
        [DOOR_CLOSE_GLYPH, "closed"],
        [DOOR_GLYPH, "menu"],
        [TAB_LABEL.look, "look"],
        // Theme change: open the theme gear, then return (bwr.tuz). The
        // picker cycle is measured only in the still case: animated cases
        // change colours every tick, so a colour change there cannot be
        // attributed to the input.
        ["⚙", "menu"],
        ...(fixture.name === "open" ? [["▶", "menu"] as const] : []),
        [TAB_LABEL.look, "look"],
      ]) {
        click = "issued";
        log({
          kind: "action",
          label,
          expected,
          ...(label === "▶" ? { colours: lastColours } : {}),
        });
        panel.stdin.write(
          JSON.stringify({ kind: "benchmarkClick", label }) + "\n",
        );
        await until(
          () => acknowledgedView === expected && click === "accepted",
          expected + " acknowledgement",
        );
        const acceptedRevision = acknowledged;
        if (unavailable === undefined)
          await until(
            () => lastVisibleRevision >= acceptedRevision,
            expected + " visible frame",
          );
        click = "idle";
      }
    }
    await delay(1200, undefined, { signal: stop.signal });
    const before = await stats();
    requireCurrentBundle(before.sourceDigest);
    if (!panel.pid) throw new Error("native panel has no process ID");
    const owned = [
      process.pid,
      panel.pid,
      before.pid,
      ...(capturePid ? [capturePid] : []),
      ...before.renderers.flatMap((renderer) =>
        renderer.process.kind === "process"
          ? [renderer.process.memory.pid]
          : [],
      ),
    ];
    const resources = async () => {
      const [rows, gpu] = await Promise.all([processes(owned), gpuBusy()]);
      log({
        kind: "resources",
        gpu,
        processes: rows.filter(
          (row) =>
            owned.includes(row.pid) ||
            row.name === "WindowServer" ||
            !alreadyRunning.has(row.pid),
        ),
      });
    };
    await resources();
    log({
      kind: "begin",
      unixMs: Date.now(),
      fixture,
      followerPid: process.pid,
      panelPid: panel.pid,
      capturePid,
    });
    sampling = true;
    const end = now() + seconds * 1000;
    while (now() < end) {
      await delay(Math.min(1000, end - now()), undefined, {
        signal: stop.signal,
      });
      await resources();
    }
    sampling = false;
    log({ kind: "end", unixMs: Date.now() });
    const after = await stats();
    fs.writeFileSync(
      path.join(dir, "stats.json"),
      JSON.stringify({ before, after }),
    );
    closing = true;
    stream.close();
    // A final acknowledgement can send the last coalesced offer.
    await until(() => acknowledged === lastSent, "final frame acknowledgement");
    console.log(fixture.name, {
      sent: lastSent,
      acknowledged,
      compositorSamples: visible,
      unavailable,
    });
    return (
      visible > 0 &&
      (fixture.effect === "none" || visibleDuringSample >= 2) &&
      unavailable === undefined
    );
  } finally {
    closing = true;
    stream?.close();
    panel.stdin.end();
    const kill = setTimeout(() => panel.kill("SIGKILL"), 10000);
    try {
      await ended;
      const remaining = await processes([]);
      log({
        kind: "remainingWebKit",
        pids: remaining
          .filter((row) => !alreadyRunning.has(row.pid))
          .map((row) => row.pid),
      });
    } finally {
      clearTimeout(kill);
      try {
        const daemonLog = endpointOf(socket).log;
        if (typeof daemonLog === "string" && fs.existsSync(daemonLog))
          fs.copyFileSync(daemonLog, path.join(dir, "daemon.log"));
      } finally {
        fs.closeSync(trace);
        await bar.stop();
      }
    }
  }
}

async function main() {
  const missing: string[] = [];
  for (const fixture of cases) {
    if (!(await runCase(scratch!, output!, fixture, Number(duration))))
      missing.push(fixture.name);
  }
  if (missing.length)
    throw new Error(
      "missing visible compositor evidence for " +
        missing.join(", ") +
        ". See case traces.",
    );
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
