// What the WebKit renderer costs to serve terminal statuslines: the packaged
// page in the direct-panel helper, on its own socket and with no daemon,
// replaying a recorded host's turns at Claude Code's pace, so another build
// can be measured on exactly the same work. It reports and judges nothing.
import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcess,
} from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { parseArgs, promisify } from "node:util";
import { linksOf } from "../../../src/click/read.js";
import { parseFrame, textOf } from "../../../src/render/frame.js";
import type {
  EventInput,
  RendererOutput,
} from "../../../src/renderer-interface/interface.js";
import {
  lineSplitter,
  rendererLineOf,
  type RendererLine,
} from "../../../src/renderer-interface/wire.js";
import { asWebKit, type Workload } from "./workload.js";

// [LAW:types-are-the-program] Which documents the renderer's opener holds
// while it serves: none, one shown panel, every session's panel attached and
// sized but never shown (the many-panel case), or every session's shown.
const PANELS = ["none", "ready", "sized", "shown"] as const;
type Panels = (typeof PANELS)[number];
const ENGINES = ["webkit", "node"] as const;
type Engine = (typeof ENGINES)[number];

const { values } = parseArgs({
  options: {
    workload: { type: "string" },
    engine: { type: "string", default: "webkit" },
    panels: { type: "string", default: "none" },
    warmup: { type: "string", default: "5" },
    seconds: { type: "string", default: "20" },
    dist: { type: "string", default: "dist" },
    helper: { type: "string" },
    // Flags for the Node renderer, such as a profiler's.
    "node-flags": { type: "string", default: "" },
    out: { type: "string" },
  },
});
if (!values.workload) throw new Error("--workload names a recorded workload");
const panels = values.panels as Panels;
if (!PANELS.includes(panels))
  throw new Error(`--panels is one of ${PANELS.join(", ")}`);
const engine = values.engine as Engine;
if (!ENGINES.includes(engine))
  throw new Error(`--engine is one of ${ENGINES.join(", ")}`);
const warmupS = Number(values.warmup);
const measureS = Number(values.seconds);
const GENERATION = "webkit-terminal-bench";

const workloadText = fs.readFileSync(values.workload, "utf8");
const workload = JSON.parse(workloadText) as Workload;
const [start, ...rest] = workload.turns;
const ids = sessionsOf(start!);
function sessionsOf(input: EventInput): string[] {
  if (input.event.kind !== "start") throw new Error("not a start");
  return input.event.sessions.map((s) => s.context.sighting.sessionId);
}
const sessionOfTurn = (input: EventInput): string | null => {
  const { event } = input;
  if (event.kind === "context" || event.kind === "request")
    return event.context.sighting.sessionId;
  if (event.kind === "effect-done") return event.session;
  return null;
};
// [LAW:one-source-of-truth] A session's statusline is the last context,
// request and effect receipt the host sent for it.
const statuslineOf = new Map(
  ids.map((id) => {
    const own = rest.filter((t) => sessionOfTurn(t) === id);
    const last = (kind: string) => own.findLast((t) => t.event.kind === kind);
    const turn = {
      context: last("context"),
      request: last("request"),
      done: last("effect-done"),
    };
    if (!turn.context || !turn.request || !turn.done)
      throw new Error(`the workload holds no whole statusline for ${id}`);
    return [id, turn as Record<keyof typeof turn, EventInput>];
  }),
);

// [LAW:effects-at-boundaries] Every reading the host would make as an
// input's slot comes: the wall instant and the monotonic tick.
const origin = performance.now();
const readings = () => ({
  at: Date.now() / 1000,
  tick: (performance.now() - origin) / 1000,
});
// Restamped with this moment's readings; a stated deadline keeps the recorded
// distance from its input's instant.
function restamp(input: EventInput): EventInput {
  const now = readings();
  const shiftMs = (now.at - input.at) * 1000;
  return JSON.parse(
    JSON.stringify({ ...input, ...now }).replace(
      /"deadline":\{"kind":"stated","at":(\d+(?:\.\d+)?)\}/g,
      (_, at: string) =>
        `"deadline":{"kind":"stated","at":${Math.round(Number(at) + shiftMs)}}`,
    ),
  ) as EventInput;
}

// Stage a private renderer copy: no installed build, daemon or terminal is
// read.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-webkit-terminal-"));
const out =
  values.out ??
  fs.mkdtempSync(path.join(os.tmpdir(), "ccb-webkit-terminal-result-"));
fs.mkdirSync(out, { recursive: true });
let finished = false;
const started = (child: ChildProcess) =>
  child.once("exit", (code, signal) => {
    if (finished) return;
    console.error(`the renderer exited (${code ?? signal}) before the run ended`);
    process.exit(1);
  });
async function until(holds: () => boolean, what: string) {
  const deadline = Date.now() + 30_000;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`never saw ${what}`);
    await new Promise((wake) => setTimeout(wake, 25));
  }
}

// [LAW:types-are-the-program] The renderer under measurement, and how its
// lines reach it: the WebKit page in the direct-panel helper over its own
// socket, or, as the control on the same lines, the Node renderer process a
// windowless engine runs over its stdio.
interface Peer {
  readonly child: ChildProcess;
  readonly lines: Readable;
  readonly write: (text: string) => void;
  readonly processes: () => Promise<Record<string, number>>;
  // What the helper says of its attached panels; the Node renderer has none.
  readonly control: Array<Record<string, unknown>>;
}
async function webkit(): Promise<Peer> {
  const page = path.join(root, "page");
  fs.cpSync(path.resolve(values.dist, "bar-window"), page, { recursive: true });
  // The helper polls for probes only while this file exists, so only a case
  // that shows a panel pays for the poll.
  if (panels === "ready" || panels === "shown")
    fs.writeFileSync(path.join(page, "probe-scope.js"), "");
  fs.writeFileSync(path.join(page, "processes.wanted"), "");
  const helper = values.helper ?? path.join(root, "direct-panel");
  if (!values.helper)
    execFileSync("sh", ["bar-window-native/tests/direct-panel/build.sh", helper]);
  const socketPath = path.join(root, "r.sock");
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  const child = spawn(
    helper,
    ["renderer", path.join(page, "index.html"), socketPath, GENERATION],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  started(child);
  const control: Array<Record<string, unknown>> = [];
  child.stdout!.setEncoding("utf8").on(
    "data",
    lineSplitter((text) => control.push(JSON.parse(text) as Record<string, unknown>)).push,
  );
  const peer = await new Promise<net.Socket>((resolve) =>
    server.once("connection", resolve),
  );
  child.once("exit", () => server.close());
  const processesFile = path.join(page, "processes.json");
  return {
    child,
    lines: peer,
    write: (text) => peer.write(text),
    control,
    processes: async () => {
      await until(() => fs.existsSync(processesFile), "the helper's WebContent processes");
      return {
        helper: child.pid!,
        ...(JSON.parse(fs.readFileSync(processesFile, "utf8")) as Record<string, number>),
      };
    },
  };
}
function node(): Peer {
  const flags = values["node-flags"].split(" ").filter((flag) => flag !== "");
  const child = spawn(
    process.execPath,
    [...flags, path.resolve(values.dist, "index.mjs"), "renderer"],
    { stdio: ["pipe", "pipe", "inherit"], cwd: out },
  );
  started(child);
  return {
    child,
    lines: child.stdout!,
    write: (text) => child.stdin!.write(text),
    control: [],
    processes: async () => ({ renderer: child.pid! }),
  };
}
if (engine === "node" && panels !== "none")
  throw new Error("the Node renderer attaches no panels");
const renderer = engine === "webkit" ? await webkit() : node();
const { child, control } = renderer;
const page = path.join(root, "page");

const owed = new Map<number, (line: RendererLine) => void>();
const booted: RendererLine[] = [];
renderer.lines.setEncoding("utf8").on(
  "data",
  lineSplitter((text) => {
    const line = rendererLineOf(text);
    if (line.kind === "started" || line.kind === "refused") {
      booted.push(line);
      return;
    }
    const settle = owed.get(line.n);
    if (!settle) throw new Error(`renderer answered ${line.n}, owed nothing`);
    owed.delete(line.n);
    settle(line);
  }).push,
);
const send = (line: unknown) => renderer.write(JSON.stringify(line) + "\n");

send({
  kind: "boot",
  boot: {
    ...workload.boot,
    locations: {
      home: root,
      configHome: path.join(root, "config"),
      dataHome: path.join(root, "data"),
      dataDirs: [path.join(root, "data")],
    },
  },
});
await until(() => booted.length > 0, "the renderer's boot answer");
if (booted[0]!.kind !== "started")
  throw new Error(`the renderer refused its boot: ${JSON.stringify(booted[0])}`);

// [LAW:no-ambient-temporal-coupling] The host's mailbox has one holder: each
// input waits for the answer to the one before it.
interface Heard {
  readonly output: RendererOutput & { turnMs: number | null };
  readonly sentAt: number;
  readonly heardAt: number;
}
let n = 0;
let mailbox: Promise<unknown> = Promise.resolve();
function deliver(input: EventInput): Promise<Heard> {
  const turn = mailbox.then(
    () =>
      new Promise<Heard>((resolve, reject) => {
        const at = ++n;
        const sentAt = performance.now();
        owed.set(at, (line) => {
          if (line.kind !== "output")
            reject(new Error(`${input.event.kind} answered ${JSON.stringify(line)}`));
          else
            resolve({
              output: line.output as Heard["output"],
              sentAt,
              heardAt: performance.now(),
            });
        });
        send({ kind: "input", n: at, input: restamp(input) });
      }),
  );
  mailbox = turn.catch(() => undefined);
  return turn;
}

const opened = await deliver(asWebKit(start!));
if (opened.output.kind !== "answered")
  throw new Error(`the start turn threw: ${JSON.stringify(opened.output)}`);

// The opener's file probes, as the direct-panel helper answers them.
let probes = 0;
async function probe(operation: string, marker: string) {
  const id = String(++probes);
  const reply = path.join(page, "reply.json");
  const ask = path.join(page, "probe.json");
  fs.writeFileSync(`${ask}.tmp`, JSON.stringify({ id, operation, marker }));
  fs.renameSync(`${ask}.tmp`, ask);
  await until(() => fs.existsSync(reply), `probe ${operation} answered`);
  const answer = JSON.parse(fs.readFileSync(reply, "utf8")) as Record<string, unknown>;
  fs.unlinkSync(reply);
  if (answer.id !== id || answer.value !== true)
    throw new Error(`probe ${operation} ${marker}: ${JSON.stringify(answer)}`);
}
const attached =
  panels === "none" ? [] : panels === "ready" ? ids.slice(0, 1) : ids;
const shown = panels === "sized" ? [] : attached;
for (const session of attached) {
  child.stdin!.write(
    JSON.stringify({
      kind: "attachPanel",
      generation: GENERATION,
      attachment: `panel-${session}`,
      session,
    }) + "\n",
  );
  await until(
    () =>
      control.some(
        (c) => c.kind === "contentHeight" && c.session === session && Number(c.rows) > 0,
      ),
    `${session} sized`,
  );
}
for (const session of shown) await probe("show", session);

const pids = await renderer.processes();
type Role = string;

// [LAW:nothing-unseen] CPU charged to each process the case owns, from ps:
// accumulated time over every thread.
async function cpuMs(): Promise<Record<Role, number>> {
  const { stdout } = await promisify(execFile)("ps", [
    "-o",
    "pid=,time=",
    "-p",
    Object.values(pids).join(","),
  ]);
  const byPid = new Map<number, number>();
  for (const line of stdout.trim().split("\n")) {
    const m = /^\s*(\d+)\s+(?:(\d+):)?(\d+):(\d+\.\d+)$/.exec(line);
    if (!m) throw new Error(`unreadable ps line: ${line}`);
    byPid.set(
      Number(m[1]),
      ((Number(m[2] ?? 0) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000,
    );
  }
  return Object.fromEntries(
    Object.entries(pids).map(([role, pid]) => {
      const ms = byPid.get(pid);
      if (ms === undefined) throw new Error(`process ${role} (${pid}) is gone`);
      return [role, ms];
    }),
  );
}

interface Served {
  readonly session: string;
  readonly second: number;
  readonly lagMs: number;
  readonly replyMs: number;
  readonly turnMs: { context: number; request: number; done: number };
  readonly frame: string;
}
const served: Served[] = [];
const failures: string[] = [];
let requestId = 0;
// One statusline as the host serves it: the session's context, the request's
// draw, then the receipt of each effect that draw returned.
async function statusline(session: string, second: number, dueAt: number) {
  const lagMs = performance.now() - dueAt;
  const recorded = statuslineOf.get(session)!;
  const ctx = await deliver(recorded.context);
  const request = recorded.request;
  if (request.event.kind !== "request") throw new Error("not a request");
  const req = await deliver({
    ...request,
    event: { ...request.event, id: ++requestId as typeof request.event.id },
  });
  const present = req.output.effects.find(
    (e) => e.kind === "present" && e.session === session,
  );
  if (req.output.kind !== "answered" || present?.kind !== "present") {
    failures.push(`${session}@${second}: ${JSON.stringify(req.output).slice(0, 400)}`);
    return;
  }
  const receipt = recorded.done;
  if (receipt.event.kind !== "effect-done") throw new Error("not a receipt");
  const { outcome } = receipt.event;
  const done = await Promise.all(
    req.output.effects.map((effect) =>
      deliver({
        ...receipt,
        event: {
          kind: "effect-done",
          session: effect.session,
          of: effect.id,
          outcome,
        },
      }),
    ),
  );
  const frame = parseFrame(present.frame);
  served.push({
    session,
    second,
    lagMs,
    replyMs: req.heardAt - ctx.sentAt,
    turnMs: {
      context: ctx.output.turnMs ?? 0,
      request: req.output.turnMs ?? 0,
      done: done.reduce((sum, d) => sum + (d.output.turnMs ?? 0), 0),
    },
    frame: JSON.stringify({ text: textOf(frame), links: linksOf(frame) }),
  });
}

// One statusline per session per second, the sessions spread evenly.
const runStart = performance.now() + 100;
const pending: Array<Promise<void>> = [];
let before:
  | { cpu: Promise<Record<Role, number>>; driver: NodeJS.CpuUsage; at: number }
  | undefined;
for (let second = 0; second < warmupS + measureS; second++)
  for (let i = 0; i < ids.length; i++) {
    const dueAt = runStart + (second + i / ids.length) * 1000;
    await new Promise((wake) => setTimeout(wake, Math.max(0, dueAt - performance.now())));
    if (second === warmupS && i === 0) {
      console.error(`measuring ${measureS}s: ${JSON.stringify(pids)}`);
      before = { cpu: cpuMs(), driver: process.cpuUsage(), at: performance.now() };
    }
    pending.push(statusline(ids[i]!, second, dueAt));
  }
await Promise.all(pending);
const after = {
  cpu: await cpuMs(),
  driver: process.cpuUsage(before!.driver),
  at: performance.now(),
};
const first = await before!.cpu;
finished = true;
child.kill();
fs.rmSync(root, { recursive: true });

const measured = served.filter((s) => s.second >= warmupS);
const quantile = (xs: readonly number[], q: number) => {
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
};
const wallS = (after.at - before!.at) / 1000;
const cpuS: Record<Role, number> = Object.fromEntries(
  Object.entries(after.cpu).map(([role, ms]) => [role, (ms - first[role]!) / 1000]),
);
const frames = new Map<string, Set<string>>();
for (const s of measured)
  frames.set(s.session, (frames.get(s.session) ?? new Set()).add(s.frame));
const turnMsSum = (key: keyof Served["turnMs"]) =>
  measured.reduce((t, s) => t + s.turnMs[key], 0);
const report = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  dist: path.resolve(values.dist),
  machine: { cpu: os.cpus()[0]?.model, cores: os.cpus().length, os: os.release() },
  loadAtStart: os.loadavg()[0],
  engine,
  workload: {
    file: path.resolve(values.workload),
    sha256: createHash("sha256").update(workloadText).digest("hex"),
    recordedAt: workload.recordedAt,
    recordedRevision: workload.revision,
    sessions: ids.length,
    panels,
    perSessionHz: 1,
    warmupS,
    measureS,
  },
  includes:
    engine === "webkit"
      ? "CPU time from ps, every thread, over the measured window: the helper (the native peer), the opener page's WebContent process and the renderer page's WebContent process. WebKit's GPU and networking services are not counted. The driver stands in for the host; its CPU is reported apart and is not the host's."
      : "CPU time from ps, every thread, over the measured window: the Node renderer process. The driver stands in for the host; its CPU is reported apart and is not the host's.",
  measured: {
    wallS,
    statuslines: measured.length,
    expected: measureS * ids.length,
    failures,
    cpuS,
    totalCpuS: Object.values(cpuS).reduce((t, s) => t + s, 0),
    shareOfOneCore: Object.fromEntries(
      Object.entries(cpuS).map(([role, s]) => [role, s / wallS]),
    ),
    driverCpuS: (after.driver.user + after.driver.system) / 1e6,
    replyMs: {
      p50: quantile(measured.map((s) => s.replyMs), 0.5),
      p95: quantile(measured.map((s) => s.replyMs), 0.95),
      max: quantile(measured.map((s) => s.replyMs), 1),
    },
    lagMsMax: quantile(measured.map((s) => s.lagMs), 1),
    turnMsSum: {
      context: turnMsSum("context"),
      request: turnMsSum("request"),
      effectDone: turnMsSum("done"),
    },
    distinctFrames: Object.fromEntries([...frames].map(([k, v]) => [k, v.size])),
  },
  frame: measured[0]?.frame,
};
const file = path.join(out, `report-${engine}-${panels}.json`);
fs.writeFileSync(file, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report.measured, null, 2));
console.log(`report: ${file}`);
process.exit(failures.length ? 1 : 0);
