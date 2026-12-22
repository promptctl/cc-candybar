// Records the renderer turns a real host sends for the comparison's sessions,
// so the comparison replays what this build's host says rather than a copy of
// an older wire. It draws on an isolated daemon over a Node renderer: no
// window, terminal or installed build is involved.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { realBarDaemon, startBar } from "../../lib/drive-bar.js";
import { shellEnvironment } from "../../lib/shell.js";
import { BUNDLE } from "../environment.js";
import {
  RECORDED_CONFIG,
  RECORDED_TERMINAL,
  sessionId,
  type Workload,
} from "./workload.js";

const { values } = parseArgs({
  options: {
    sessions: { type: "string", default: "19" },
    rounds: { type: "string", default: "3" },
    out: { type: "string" },
  },
});
const sessions = Number(values.sessions);
const rounds = Number(values.rounds);
if (!values.out) throw new Error("--out names the workload file to write");

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-wt-record-"));
const config = path.join(scratch, "config.json");
fs.writeFileSync(config, JSON.stringify(RECORDED_CONFIG));
const recording = path.join(scratch, "turns.jsonl");
let env: NodeJS.ProcessEnv | undefined;
const bar = await startBar(
  {
    ...RECORDED_TERMINAL,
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
const record = (...args: string[]) =>
  execFileSync(process.execPath, [BUNDLE, "record", ...args], {
    env,
    encoding: "utf8",
  });
try {
  const ids = Array.from({ length: sessions }, (_, i) => sessionId(i));
  // Every session is known to the host before the recorded generation boots,
  // so its start holds them all, as a renderer restarted under a busy host's does.
  for (const id of ids) await bar.session(id).render();
  record("start", recording);
  for (let round = 0; round < rounds; round++)
    for (const id of ids) await bar.session(id).render();
  record("stop");
} finally {
  await bar.stop();
}
const entries = fs
  .readFileSync(recording, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as { kind: string; input?: unknown });
const workload: Workload = {
  recordedAt: new Date().toISOString(),
  revision: execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  sessions,
  rounds,
  boot: entries.find((e) => e.kind === "boot")!.input as Workload["boot"],
  turns: entries.flatMap((e) =>
    e.kind === "turn" ? [e.input as Workload["turns"][number]] : [],
  ),
};
fs.writeFileSync(values.out, JSON.stringify(workload));
fs.rmSync(scratch, { recursive: true });
const kinds = workload.turns.map((t) => t.event.kind);
console.log(`${kinds.length} turns: ${kinds.join(" ")}`);
