// The page's transport on GitHub Pages: the daemon runs in this page.
//
// [LAW:single-enforcer] A render and a click are the daemon's own request
// handler (`createDaemon`'s `reply`), sent the request the Rust client and the
// URL handler send, a render asking for the Frame. Nothing here renders: the daemon reads the
// simulated machine (world.ts) through node:fs and node:child_process, as it
// reads a real one, and the scenario (scenario.ts) moves that machine.

import { systemRegion } from "../src/utils/region.js";
import { inProcessParser } from "../src/utils/transcript-parser";
import { inProcessRenderer } from "../src/in-process-renderer";
import {
  keyedEnvironment,
  plainEnvironment,
} from "../src/daemon/foundations/session-env";
import { VERB_COPY } from "../src/click/wire";
import { daemonWorld } from "../src/host";
import {
  describeLink,
  effectsOf,
  HOST_VERBS,
  linksOf,
} from "../src/click/read";
import { createDaemon } from "../src/daemon/daemon";
import { memoryLimitBytes } from "../src/daemon/limits";
import { DaemonLog } from "../src/daemon/log";
import { daemonPaths } from "../src/daemon/paths";
import { productionAdapters } from "../src/daemon/production-adapters";
import { ephemeralSessionFile } from "../src/daemon/session-state-file";
import { ephemeralSessionStorage } from "../src/daemon/session-stores";
import { DEFAULT_RENDERER_NAME } from "../src/daemon/foundations/renderer-name";
import {
  PROTOCOL_VERSION,
  type ClickRequest,
  type ReaderRenderRequest,
  type Response,
} from "../src/daemon/foundations/protocol";
import { composeBar, parseFrame, type Frame } from "../src/render/frame";
import type { ClaudeHookData } from "../src/utils/claude";
import {
  DURATION,
  INITIAL_MOMENT,
  INITIAL_REPO,
  STEPS,
  type Entry,
  type Moment,
  type ScenarioRepo,
  type Step,
} from "./scenario";
import {
  CLAUDE_DIR,
  REPO,
  appendTranscript,
  forgetWrites,
  installPlugin,
  deployment,
  currentConfig,
  writeConfig,
  newTranscript,
  seedWorld,
  updateRepo,
  type RepoState,
} from "./world";
import type { Guide, Meter, Playback } from "./guide-api";
import { cells, changeRow, inspectConfig, row, segments, themes } from "./preview";
import { TAKEN } from "../src/daemon/foundations/delivery";

// Where the deploy publishes the landscape explorer, relative to this page; null outside the deploy.
declare const __LANDSCAPE__: string | null;
// The page's clipboard (this file is checked against Node's types, which have no `navigator`).
declare const navigator: {
  readonly clipboard: { writeText(text: string): Promise<void> };
};

interface Size {
  readonly width: number;
  readonly rows: number;
}

const CONTEXT_WINDOW = 200_000;
const TICK_MS = 250;
const PAUSE_AT_END_MS = 6000;

// ── The session and the scenario clock ──
//
// One session for the life of the page: the scenario replaying, looping or
// being seeked rewrites its transcript and moves its repository, as a session's
// own turns would, but never takes away what the visitor did in the bar (an
// open menu, a theme, a draft). Only "new session" starts another.
let sessionId = crypto.randomUUID();
let transcript = "";
let moment: Required<Moment> = INITIAL_MOMENT;
// A what-if reading lasts until the visitor resumes or seeks. The transcript
// stays intact while the Status hook reports the value under investigation.
let trial: Partial<Record<Meter, number>> | null = null;
const usageNow = () => ({
  context: Math.round(moment.context * 100 / CONTEXT_WINDOW),
  fiveHour: moment.fiveHour,
  ...trial,
});
let prompt = "";
let applied = 0; // how many STEPS have happened
let t = 0; // scenario seconds
let speed = 1;
let playing = true;
let serial = 0;
let endedAt: number | null = null; // when the scenario reached its end, while it holds the last frame

const nowSec = (): number => Date.now() / 1000;
// A moment of the scenario on the clock: `at` seconds into it is `t - at` seconds ago.
const clockAt = (at: number): number => nowSec() - (t - at);
const id = (prefix: string): string => `${prefix}_${(serial++).toString(36)}`;

const onClock = ({
  headAt,
  ...rest
}: Partial<ScenarioRepo>): Partial<RepoState> =>
  headAt === undefined
    ? rest
    : { ...rest, headTime: Math.floor(clockAt(headAt)) };

seedWorld(onClock(INITIAL_REPO) as RepoState);
// The simulated page serves without arming production socket resources.
// The page is a process main of its own: it reads the machine it runs on (the
// simulated one, under the node shims) once.
// [LAW:single-enforcer] Its world is the daemon's: its clock reports into the
// inbox the page's bar shows task throws from.
const WORLD = daemonWorld(
  (host, clock) => new DaemonLog(daemonPaths(host).log, clock),
);
const HOST = WORLD.host;
// The environment the page's session reports: the world's, its Claude Code
// directory the world's own.
const SESSION_ENV = {
  ...plainEnvironment(HOST.env),
  CLAUDE_CONFIG_DIR: CLAUDE_DIR,
};
const paths = daemonPaths(HOST);
const adapters = productionAdapters(paths, WORLD.log, WORLD.clock);
const pageDaemon = createDaemon({
  region: systemRegion(),
  ...adapters,
  renderer: inProcessRenderer(),
  transcriptParser: () => inProcessParser(),
  paths,
  host: HOST,
  bundle: {
    digest: null,
    path: "/app/dist/index.mjs",
    node: [],
    targets: [],
  },
  rendererName: DEFAULT_RENDERER_NAME,
  // Its picks and history live only as long as the page.
  sessionStorage: () => ephemeralSessionStorage(),
  // Its sessions are the page's own, for as long as it is open.
  sessionBook: () => ephemeralSessionFile(),
  memoryLimitBytes: memoryLimitBytes(HOST.env),
  clock: WORLD.clock,
  exit: (code) => {
    throw new Error(`the page's daemon asked to exit ${code}`);
  },
}).serve();

function lines(entry: Entry, at: number): object[] {
  const base = {
    timestamp: new Date(clockAt(at) * 1000).toISOString(),
    sessionId,
    cwd: REPO,
    isSidechain: false,
    uuid: id("u"),
  };
  const usage = (output: number) => ({
    input_tokens: 4,
    output_tokens: output,
    cache_creation_input_tokens: 800,
    cache_read_input_tokens: moment.context,
  });
  const assistant = (content: object[], output: number) => ({
    ...base,
    type: "assistant",
    requestId: id("req"),
    message: {
      id: id("msg"),
      model: "claude-opus-4-8",
      role: "assistant",
      type: "message",
      content,
      usage: usage(output),
    },
  });
  switch (entry.kind) {
    case "user":
      return [
        {
          ...base,
          type: "user",
          message: { role: "user", content: entry.text },
        },
      ];
    case "command":
      return [
        {
          ...base,
          type: "user",
          message: {
            role: "user",
            content: `<command-name>${entry.name}</command-name>\n<command-message>${entry.name.slice(1)}</command-message>\n<command-args></command-args>`,
          },
        },
      ];
    case "tools":
      return [
        assistant(
          entry.calls.map((c) => ({
            type: "tool_use",
            id: c.id,
            name: c.name,
            input: c.input ?? {},
          })),
          entry.output ?? 100,
        ),
      ];
    case "results":
      return [
        {
          ...base,
          type: "user",
          message: {
            role: "user",
            content: entry.ids.map((tool_use_id) => ({
              type: "tool_result",
              tool_use_id,
              content: "ok",
            })),
          },
        },
      ];
    case "reply":
      return [
        assistant([{ type: "text", text: entry.text }], entry.output ?? 200),
      ];
  }
}

function happen(step: Step): void {
  for (const event of step.transcript ?? []) {
    if (event.kind === "user") prompt = event.text;
    if (event.kind === "command") prompt = event.name;
  }
  moment = { ...moment, ...step.hook };
  if (step.repo) updateRepo(onClock(step.repo));
  appendTranscript(
    transcript,
    (step.transcript ?? []).flatMap((e) => lines(e, step.at)),
  );
}

/** Put the session at `seconds` into the scenario: everything before it has happened. */
function startAt(seconds: number): void {
  endedAt = null;
  transcript = newTranscript(sessionId);
  moment = INITIAL_MOMENT;
  prompt = "";
  applied = 0;
  t = seconds;
  updateRepo(onClock(INITIAL_REPO));
  while (applied < STEPS.length && STEPS[applied]!.at <= t)
    happen(STEPS[applied++]!);
}

function hookData(): ClaudeHookData {
  const now = Math.floor(nowSec());
  const { context: used, fiveHour } = usageNow();
  const tokens = trial?.context === undefined ? moment.context : used * CONTEXT_WINDOW / 100;
  return {
    hook_event_name: "Status",
    session_id: sessionId,
    transcript_path: transcript,
    cwd: REPO,
    version: "2.1.0",
    model: { id: "claude-opus-4-8", display_name: "Opus 4.8" },
    workspace: { current_dir: REPO, project_dir: REPO, added_dirs: [] },
    cost: {
      total_cost_usd: moment.costUsd,
      total_duration_ms: t * 1000,
      total_api_duration_ms: t * 600,
      total_lines_added: moment.linesAdded,
      total_lines_removed: moment.linesRemoved,
    },
    context_window: {
      context_window_size: CONTEXT_WINDOW,
      used_percentage: used,
      remaining_percentage: 100 - used,
      current_usage: {
        input_tokens: 2000,
        cache_creation_input_tokens: 4000,
        cache_read_input_tokens: tokens - 6000,
      },
    },
    rate_limits: {
      five_hour: {
        used_percentage: fiveHour,
        resets_at: now + 2 * 3600 + 17 * 60,
      },
      seven_day: {
        used_percentage: moment.sevenDay,
        resets_at: now + 4 * 86400,
      },
    },
  };
}

async function daemon(
  request: ReaderRenderRequest | ClickRequest,
): Promise<Extract<Response, { ok: true }>> {
  // In the page there is no socket, so no reply timer to have fired, and the
  // answer in hand is the one the page draws.
  const { resp, settled } = await pageDaemon.reply(
    request,
    () => false,
    pageDaemon.stats.accept(),
    () => false,
  );
  settled(TAKEN);
  if (!resp.ok) throw new Error(`${resp.error} (${resp.code})`);
  return resp;
}

// The Frame the daemon draws at `size`.
async function frame(size: Size): Promise<Frame> {
  const resp = await daemon({
    v: PROTOCOL_VERSION,
    kind: "render",
    encoding: "frame",
    ...keyedEnvironment(SESSION_ENV),
    hookData: hookData(),
    args: ["cc-candybar"],
    cwd: REPO,
    termCols: size.width,
    termRows: size.rows,
  });
  if (!("frame" in resp))
    throw new Error(`a render answered no frame: ${JSON.stringify(resp)}`);
  return parseFrame(resp.frame);
}

async function render(size: Size) {
  const drawn = await frame(size);
  return {
    ansi: composeBar(drawn),
    links: linksOf(drawn).map((l) => ({
      ...l,
      does: describeLink(l, sessionId),
    })),
    refused: null as string | null,
  };
}

// The page's clipboard. The write starts before anything is awaited: a browser
// copies only while the click's own gesture is live. [LAW:no-silent-failure] A
// copy the browser refuses says so, with the text it would have copied.
function copy(text: string): Promise<string | null> {
  let writing: Promise<void>;
  try {
    writing = navigator.clipboard.writeText(text);
  } catch (e) {
    writing = Promise.reject(e);
  }
  return writing.then(
    () => null,
    (e: unknown) =>
      `the browser did not copy (${e instanceof Error ? e.message : String(e)}); the text: ${text}`,
  );
}

// A click carrying a verb that acts on the machine (HOST_VERBS) is never sent
// to the daemon, as on any bar driven outside a real session. A click that only
// copies is the page's own to do: its clipboard.
async function activate(url: string): Promise<string | null> {
  const effects = effectsOf(url);
  const host = effects.filter((e) => HOST_VERBS.has(e.verb));
  if (host.length > 0) {
    const copiesOnly = effects.every((e) => e.verb === VERB_COPY);
    const refused = copiesOnly
      ? await copy(effects.map((e) => e.args.join("/")).join("\n"))
      : `not sent: on a real machine this ${host.map((e) => HOST_VERBS.get(e.verb)).join(", ")}`;
    return refused;
  }
  let refused: string | null = null;
  try {
    await daemon({ v: PROTOCOL_VERSION, kind: "click", url });
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  return refused;
}

function clickThrough<T>(draw: (size: Size) => Promise<T>) {
  return async (url: string, size: Size) => {
    const refused = await activate(url);
    return { ...(await draw(size)), refused };
  };
}

const display = async (size: Size) => ({
  lines: cells(await frame(size), sessionId),
  source: currentConfig(),
  refused: null as string | null,
});

// ── The player ──
type Listener = (state: Playback & {
  index: number;
  progress: number;
}) => void;
const listeners = new Set<Listener>();
const notify = (): void => {
  const index = Math.max(0, applied - 1);
  const { turn, caption } = STEPS[index]!;
  const state = {
    index, prompt, turn, seconds: t, speed,
    caption: trial ? "Testing a different usage level. Play to resume the sample." : caption,
    usage: usageNow(), adjusting: trial !== null,
    playing,
    progress: Math.min(1, t / DURATION),
  };
  for (const l of listeners) l(state);
};

let lastNotified = 0;
// The scenario moves by the time that actually passed (a background tab's timers
// are throttled), at the chosen speed; paused, it does not move.
let lastTick = Date.now();
// Playing, the scenario advances; at the end it holds the last frame, then goes round again.
// Returns whether a step happened.
function advance(elapsed: number): boolean {
  if (t >= DURATION) {
    endedAt ??= Date.now();
    if (Date.now() - endedAt < PAUSE_AT_END_MS) return false;
    endedAt = null;
    startAt(0);
    return true;
  }
  t = Math.min(DURATION, t + elapsed * speed);
  const before = applied;
  while (applied < STEPS.length && STEPS[applied]!.at <= t)
    happen(STEPS[applied++]!);
  return applied !== before;
}

setInterval(() => {
  const elapsed = (Date.now() - lastTick) / 1000;
  lastTick = Date.now();
  const stepped = playing && advance(elapsed);
  // [LAW:no-ambient-temporal-coupling] One cadence for the player and the
  // daemon's own clocks and watchers. They keep reporting while replay is paused.
  if (stepped || Date.now() - lastNotified >= 1000) {
    lastNotified = Date.now();
    notify();
  }
}, TICK_MS);

startAt(0);

// A replacement starts with no menu or unsaved picks that could mask a file
// setting. Seeking a different step in the same session preserves both.
function newSession(): void {
  pageDaemon.rediscover();
  sessionId = crypto.randomUUID();
  startAt(t);
  notify();
}

export const transport = {
  about:
    '<a href="./">← Examples and setup</a> · This is <a href="https://github.com/promptctl/cc-candybar">cc-candybar</a>\'s own daemon, compiled for the browser and running in this page against a simulated machine. ' +
    "The bar replays a few turns of a Claude Code session. Every click is real: open the 🍫 menu, switch themes, arrange segments.",
  landscape: __LANDSCAPE__,
  frame,
  render,
  click: clickThrough(render),
  // A new session over the bundled config: what the visitor's clicks wrote is
  // undone, and the daemon re-reads the config now, as a save's click does after it writes.
  restart: async (size: Size) => {
    forgetWrites();
    newSession();
    return render(size);
  },
  scenario: {
    steps: STEPS.map((s) => ({
      turn: s.turn,
      caption: s.caption,
      at: s.at / DURATION,
    })),
    subscribe: (l: Listener) => {
      listeners.add(l);
      notify();
      return () => listeners.delete(l);
    },
    playing: () => playing,
    play: () => {
      trial = null;
      playing = true;
      notify();
    },
    pause: () => {
      playing = false;
      notify();
    },
    replay: () => {
      trial = null;
      startAt(0);
      playing = true;
      notify();
    },
    seek: (fraction: number) => {
      trial = null;
      startAt(fraction * DURATION);
      notify();
    },
    // Fractions lose event boundaries: (52 / 90) * 90 lands before the commit.
    seekSeconds: (seconds: number) => {
      playing = false;
      trial = null;
      startAt(seconds);
      notify();
    },
    adjust(field: Meter, used: number) {
      playing = false;
      trial = { [field]: used };
      notify();
    },
    setSpeed: (n: number) => {
      speed = n;
      notify();
    },
  },
};

export const guide: Guide = {
  landscape: transport.landscape,
  duration: DURATION,
  scenario: transport.scenario,
  render: display, click: clickThrough(display),
  themes, segments, row, changeRow,
  installPlugin, deployment,
  apply(text) {
    const warnings = inspectConfig(text, WORLD);
    writeConfig(text);
    newSession();
    return warnings;
  },
};
