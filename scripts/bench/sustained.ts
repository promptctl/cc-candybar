// Two private sessions. A follows an actual feed, B makes one ordinary render
// at a time. Neither session requests window placement or uses a live tmux.
import { PER_RENDERER } from "../../src/config/globals-fields";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { decodeAnsi } from "@promptctl/rich-js";
import {
  BUNDLE,
  captureEnvironment,
  requireCurrentBundle,
} from "./environment";
import { startDaemonWithEnv } from "../lib/daemon/isolated";
import { sendRender } from "../lib/daemon/requests";
import { sendDaemonRequest } from "../lib/daemon/wire";
import { atBarStop, linksOf, startBar } from "../lib/drive-bar";
import { BAR_SESSION_ID, statusHook } from "../lib/hook-data";
import { shellEnvironment } from "../lib/shell";
import { reportedEnvironment } from "../lib/session-env";
import { daemonArgs } from "../../src/daemon/acquire";
import { RENDER_BUDGETS } from "../../src/daemon/client";
import {
  openFrameStream,
  type FrameStream,
} from "../../src/daemon/client-frames";
import {
  ClientTimeoutError,
  PROTOCOL_VERSION,
} from "../../src/daemon/foundations/protocol";
import { PARENT_PID_ENV } from "../../src/daemon/parent-watchdog";
import { DOOR_GLYPH } from "../../src/config/glyph-library";
import { TAB_LABEL } from "../../src/config/menu-places";
import { LOOP_NAMES } from "../../src/themes/policy";
import { processes } from "./visible-window/resources";

const now = () => Number(process.hrtime.bigint()) / 1e6;
const shell = shellEnvironment(process.env);
const [output, engine, lane, binding, motion, count] = process.argv.slice(2);
const n = Number(count);
if (
  !output ||
  (engine !== "node" && engine !== "webkit") ||
  (lane !== "statusline" && lane !== "pane") ||
  (binding !== "shared" && binding !== "separate") ||
  (motion !== "still" && motion !== "moving" && motion !== "idle") ||
  !Number.isInteger(n) ||
  n < 1 ||
  n > 3000
)
  throw Error(
    "expected fresh directory, node|webkit, statusline|pane, shared|separate, idle|still|moving and 1–3000 polls",
  );
const dir = path.resolve(output);
fs.mkdirSync(dir);
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "cc-sustain-"));
const config = path.join(dir, "first.json");
const second = path.join(dir, "second.json");
const effect = motion === "moving" ? LOOP_NAMES.join("+") : "none";
const existing = new Set(
  engine === "webkit" ? (await processes([])).map((p) => p.pid) : [],
);
const renderer = lane === "pane" ? "tmux" : "juiced";
fs.writeFileSync(
  config,
  JSON.stringify({
    globals: {
      renderer,
      [PER_RENDERER.engine.key(renderer)]: engine,
      [PER_RENDERER.animationSpeed.key(renderer)]: "20x",
      effect,
      menuTimeout: 600,
      [PER_RENDERER.transitions.key(renderer)]: false,
    },
  }),
);
fs.writeFileSync(
  second,
  JSON.stringify({
    globals: {
      renderer: "native",
      [PER_RENDERER.engine.key("native")]: binding === "shared" ? engine : "node",
    },
    variables: { marker: { kind: "input", path: "model.display_name" } },
    segments: { echo: { template: "{{ .marker }}" } },
    root: { h: ["echo", "settings"] },
  }),
);
let socket = "",
  claude = "";
const bar = await startBar(
  { width: 146, rows: 36, config, cwd, ssh: false, shell },
  async (isolated) => {
    socket = isolated.sockPath;
    claude = isolated.env.CLAUDE_CONFIG_DIR!;
    const daemon = await startDaemonWithEnv(
      {
        ...isolated.env,
        [PARENT_PID_ENV]: String(process.pid),
        CANDYBAR_BENCH_DIR: dir,
        NODE_OPTIONS:
          "--require " +
          JSON.stringify(
            path.resolve("scripts/bench/visible-window/process-sample.cjs"),
          ),
      },
      async () => ({ release() {} }),
      AbortSignal.timeout(12000),
      (env) => ({ bin: process.execPath, args: daemonArgs(BUNDLE, env) }),
    );
    return {
      target: socket,
      removeDirectories: atBarStop,
      stop: async () => {
        await daemon.stop("SIGTERM");
      },
    };
  },
);
async function stats() {
  const r = await sendDaemonRequest(socket, {
    kind: "stats",
    v: PROTOCOL_VERSION,
  });
  if (!r.ok || !("stats" in r)) throw Error("missing daemon snapshot");
  requireCurrentBundle(r.stats.sourceDigest);
  return {
    feeds: r.stats.frameFeeds,
    renderers: r.stats.renderers.map((r) => ({
      name: r.name,
      pid: r.process.kind === "process" ? r.process.memory.pid : null,
      drawn: r.stats.kind === "failed" ? null : r.stats.value.framesDrawn,
    })),
  };
}
const named = engine === "node" && binding === "separate";
const poll = async (
  index: number,
  retries = 8,
): Promise<{ start: number; end: number; timeout: boolean }> => {
  const nonce = "poll-" + index + "-end";
  const ask = {
    env: {
      ...reportedEnvironment(shell.PATH, claude),
      ...(named && { CC_CANDYBAR_NAME: "probe" }),
    },
    ...(named && {
      client: { kind: "node" as const, bundle: BUNDLE, source: null },
    }),
    args: ["cc-candybar", "--config", second],
    cwd,
    termCols: 146,
    termRows: 36,
    hookData: {
      ...statusHook("observer", cwd, path.join(cwd, "empty.jsonl")),
      model: { id: "probe", display_name: nonce },
    },
  };
  const start = now();
  const r = await sendRender(
    socket,
    ask,
    "ansi",
    index < 0 ? 5000 : RENDER_BUDGETS.budgetMs,
  ).catch((error: unknown) => {
    if (error instanceof ClientTimeoutError) return null;
    throw error;
  });
  const end = now();
  // [LAW:no-ambient-temporal-coupling] Only initial unmeasured requests can
  // retry the host's startup timeout. A sampled request gets one attempt.
  if (!r || (!r.ok && r.code === "TIMEOUT")) {
    if (index >= 0) return { start, end, timeout: true };
    if (retries > 0) return poll(index, retries - 1);
    throw Error("warmup did not settle");
  }
  if (!r.ok || !("output" in r) || !decodeAnsi(r.output).plain.includes(nonce))
    throw Error("bad poll " + index + " " + JSON.stringify(r).slice(0, 300));
  return { start, end, timeout: false };
};
let stream: FrameStream | undefined;
try {
  const environment = captureEnvironment();
  let view = await bar.render();
  for (const link of motion === "idle" ? [] : [DOOR_GLYPH, TAB_LABEL.look]) {
    const target = linksOf(view).find((l) => l.text.startsWith(link));
    if (!target) throw Error("missing " + link);
    const click = await bar.follow(target.url);
    view = click.rendered;
    if (click.refused) throw Error(click.refused);
  }
  const frames: { ms: number; bytes: number; changed: boolean }[] = [];
  let last = "",
    failure = "";
  stream = openFrameStream(
    socket,
    BAR_SESSION_ID,
    lane,
    (r, bytes) => {
      if (!r.ok || !("output" in r) || "hits" in r !== (lane === "pane")) {
        failure = "bad frame " + JSON.stringify(r).slice(0, 200);
        return;
      }
      frames.push({ ms: now(), bytes, changed: last !== r.output });
      last = r.output;
    },
    (end) => {
      failure = "stream ended " + JSON.stringify(end);
    },
  );
  for (let i = -12; i < 0; i++) {
    await poll(i);
    await delay(250);
  }
  if (failure || !last) throw Error(failure || "no opening frame");
  const before = await stats();
  const text = decodeAnsi(last).plain;
  if ((motion !== "idle") !== text.includes("endcaps"))
    throw Error("unexpected menu " + text);
  console.log(before, text.slice(0, 200));
  const owned = before.renderers.flatMap((r) =>
    r.pid === null ? [] : [r.pid],
  );
  const resources = async () =>
    engine === "webkit"
      ? (await processes(owned)).filter((p) => !existing.has(p.pid))
      : [];
  await delay(500);
  const initial = await resources();
  const polls = [];
  const start = now();
  // Offset from the feed period so requests sample different phases.
  const period = 173;
  for (let i = 0; i < n; i++) {
    await delay(Math.max(0, start + i * period - now()));
    if (failure) throw Error(failure);
    polls.push(await poll(i));
  }
  await delay(Math.max(0, start + n * period - now()));
  const end = now();
  const received = frames.filter((f) => f.ms >= start && f.ms < end);
  if (failure || (motion === "moving" && !received.some((f) => f.changed)))
    throw Error(failure || "moving feed never changed");
  const final = await resources();
  const after = await stats();
  const result = {
    environment,
    engine,
    lane,
    binding,
    motion,
    effect,
    initial,
    final,
    budgetMs: RENDER_BUDGETS.budgetMs,
    period,
    start,
    end,
    before,
    after,
    polls,
    received,
  };
  fs.writeFileSync(path.join(dir, "observations.json"), JSON.stringify(result));
  console.log(after, received.length, "delivered", polls.length, "attempts");
} finally {
  stream?.close();
  await bar.stop();
  fs.rmSync(cwd, { recursive: true, force: true });
}
