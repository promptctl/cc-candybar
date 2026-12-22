// What the host costs to serve the comparison's statuslines: the isolated
// daemon the workload is recorded from, asked at the replay's pace for the
// same sessions and bar. The renderer replay (`run.ts`) has no host, so this
// is the host's share of the same work. It reports and judges nothing.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import type { StatsSnapshot } from "../../../src/daemon/foundations/stats-snapshot.js";
import { textOf } from "../../../src/render/frame.js";
import { BUNDLE } from "../environment.js";
import { realBarDaemon, startBar } from "../../lib/drive-bar.js";
import { shellEnvironment } from "../../lib/shell.js";
import { paced, processCpuMs, quantiles } from "./measure.js";
import { RECORDED_CONFIG, sessionId } from "./workload.js";

const { values } = parseArgs({
  options: {
    sessions: { type: "string", default: "19" },
    warmup: { type: "string", default: "60" },
    seconds: { type: "string", default: "20" },
    out: { type: "string" },
  },
});
if (!values.out) throw new Error("--out names the report's directory");
const warmupS = Number(values.warmup);
const measureS = Number(values.seconds);
const ids = Array.from({ length: Number(values.sessions) }, (_, i) =>
  sessionId(i),
);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-wt-host-"));
const config = path.join(scratch, "config.json");
fs.writeFileSync(config, JSON.stringify(RECORDED_CONFIG));
let env: NodeJS.ProcessEnv | undefined;
const bar = await startBar(
  {
    width: 62,
    rows: 36,
    config,
    cwd: scratch,
    ssh: false,
    shell: shellEnvironment(process.env),
  },
  async (isolated) => {
    env = isolated.env;
    return realBarDaemon(isolated);
  },
);

// [LAW:one-source-of-truth] The daemon names its own pid and the processes
// of the renderers it started.
function processes(): Record<string, number> {
  const stats = JSON.parse(
    execFileSync(process.execPath, [BUNDLE, "daemon-stats", "--json"], {
      env,
      encoding: "utf8",
    }),
  ) as StatsSnapshot;
  return Object.fromEntries([
    ["host", stats.pid],
    ...stats.renderers.flatMap(({ name, process }) =>
      process.kind === "process"
        ? [[`renderer ${name}`, process.memory.pid] as const]
        : [],
    ),
  ]);
}

interface Served {
  readonly session: string;
  readonly second: number;
  readonly replyMs: number;
  readonly frame: string;
}
const served: Served[] = [];
const failures: string[] = [];
let pids: Record<string, number> = {};
try {
  // Every session is known before the warmup starts, as in the recording.
  for (const id of ids) await bar.session(id).render();
  pids = processes();
  const before = await paced(
    ids,
    warmupS,
    measureS,
    () => {
      console.error(`measuring ${measureS}s: ${JSON.stringify(pids)}`);
      return {
        cpu: processCpuMs(pids),
        driver: process.cpuUsage(),
        at: performance.now(),
      };
    },
    async (session, second, dueAt) => {
      try {
        const frame = await bar.session(session).render();
        served.push({
          session,
          second,
          replyMs: performance.now() - dueAt,
          frame: textOf(frame),
        });
      } catch (error) {
        failures.push(`${session}@${second}: ${String(error)}`);
      }
    },
  );
  const after = {
    cpu: await processCpuMs(pids),
    driver: process.cpuUsage(before.driver),
    at: performance.now(),
  };
  const first = await before.cpu;
  const measured = served.filter((s) => s.second >= warmupS);
  const wallS = (after.at - before.at) / 1000;
  const cpuS = Object.fromEntries(
    Object.entries(after.cpu).map(([role, ms]) => [
      role,
      (ms - first[role]!) / 1000,
    ]),
  );
  const frames = new Map<string, Set<string>>();
  for (const s of measured)
    frames.set(s.session, (frames.get(s.session) ?? new Set()).add(s.frame));
  const report = {
    revision: execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    machine: {
      cpu: os.cpus()[0]?.model,
      cores: os.cpus().length,
      os: os.release(),
    },
    loadAtStart: os.loadavg()[0],
    workload: { sessions: ids.length, perSessionHz: 1, warmupS, measureS },
    includes:
      "CPU time from ps, every thread, over the measured window: the daemon (the host, run from this checkout's source) and each renderer process it reports. The driver asks the daemon over its socket in-process, as Claude Code's client would; its CPU is reported apart. The per-statusline client process is not counted. Reply time runs from a statusline's due time to its frame.",
    measured: {
      wallS,
      statuslines: measured.length,
      expected: measureS * ids.length,
      failures,
      cpuS,
      driverCpuS: (after.driver.user + after.driver.system) / 1e6,
      replyMs: quantiles(measured.map((s) => s.replyMs)),
      frames: Object.fromEntries([...frames].map(([k, v]) => [k, [...v]])),
    },
  };
  fs.mkdirSync(values.out, { recursive: true });
  const file = path.join(values.out, "report-host.json");
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.measured.cpuS, null, 2));
  console.log(`report: ${file}`);
} finally {
  await bar.stop();
  fs.rmSync(scratch, { recursive: true });
}
process.exit(failures.length ? 1 : 0);
