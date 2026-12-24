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
import { VERB_COPY, VERB_RUN } from "../src/click/wire";
import { daemonWorld } from "../src/host";
import {
  effectsOf,
  HOST_VERBS,
} from "../src/click/read";
import { createDaemon } from "../src/daemon/daemon";
import { memoryLimitBytes } from "../src/daemon/limits";
import { DaemonLog } from "../src/daemon/log";
import { daemonPaths, locations } from "../src/daemon/paths";
import { productionAdapters } from "../src/daemon/production-adapters";
import { ephemeralSessionFile } from "../src/daemon/session-state-file";
import { ephemeralSessionStorage } from "../src/daemon/session-stores";
import { DEFAULT_RENDERER_NAME } from "../src/daemon/foundations/renderer-name";
import {
  PROTOCOL_VERSION,
  type ClickRequest,
  type PointerRequest,
  type ReaderRenderRequest,
  type Response,
} from "../src/daemon/foundations/protocol";
import { fitStartup } from "./startup";
import { composeBar, transitions } from "../src/render/frame";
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
  installPlugin,
  setData,
  currentConfig,
  writeConfig,
  newTranscript,
  seedWorld,
  updateRepo,
  type RepoState,
} from "./world";
import type { Display, Guide, Meter, Playback } from "./guide-api";
import { cells, changeRow, describe, download, inspectConfig, segments, themes } from "./preview";
import { publishingFrames } from "../src/daemon/foundations/frame-publication";
import { linkSignerOver } from "../src/click/link-signer";
import { sessionIdOf } from "../src/daemon/foundations/session-id";
import type { WindowReader, SwitchChoice } from "../src/renderer/main";
import { panelRows } from "../src/bar-window/panel-rows";
import { instantAt, readingsAt } from "../src/utils/instant";
import { WINDOW_GESTURES } from "../src/bar-window/page-engine";
import { supersededBecause, TAKEN } from "../src/daemon/foundations/delivery";
import { authoringTree, traceRuns, fragments } from "./inspect";
import { followTerminal } from "./feed";
import { LiveSession } from "./live-session";
import type { LiveSource } from "./activity";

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
// [LAW:one-source-of-truth] This is one recording. Its identity and transcript
// survive layout changes, so "today" never bills an edit as another Claude run.
const sessionId = crypto.randomUUID();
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
let endHold = 0; // milliseconds spent playing the final frame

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
// [LAW:effects-at-boundaries] Each preview owns its daemon, session picks,
// watchers and ephemeral stores. Seeking within a recording keeps them alive.
function preview(configDir = CLAUDE_DIR) {
  // [LAW:single-enforcer] The daemon and clock report failures to the same inbox.
  const world = daemonWorld(
    (host, clock) => new DaemonLog(daemonPaths(host).log, clock),
  );
  const host = world.host;
  // The environment the page's session reports: the world's, its Claude Code
  // directory the world's own.
  const env = {
    ...plainEnvironment(host.env),
    CLAUDE_CONFIG_DIR: configDir,
  };
  const paths = daemonPaths(host);
  const adapters = productionAdapters(paths, world.log, world.clock);
  let read: WindowReader;
  let animation: SwitchChoice;
  const open = (terminal: boolean) => ({
    terminal, lifetime: new AbortController(), destination: undefined as AbortSignal | undefined,
    hover: null as string | null,
  });
  let surface = open(false);
  let visible = true;
  let feed: ReturnType<typeof followTerminal> | undefined;
  function detach(terminal = surface.terminal) {
    const prior = surface;
    surface = open(terminal);
    if (prior.terminal !== terminal) prior.destination = surface.lifetime.signal;
    prior.lifetime.abort();
    feed?.close();
    feed = undefined;
  }
  const publish = publishingFrames(linkSignerOver(adapters.linkKey));
  // [LAW:effects-at-boundaries] The window lives here. Consume its declaration
  // locally so the daemon never starts a second process or places a desktop panel.
  const renderer = inProcessRenderer(core => ({
    async answer(input) {
      const result = await core.answer(input);
      const { event } = input;
      if (current?.world === world) {
        const choice = result.subscriptions.lanes[sessionIdOf(live?.id ?? sessionId)];
        const terminal = choice?.lane === "statusline";
        if (choice && terminal !== surface.terminal) {
          // [LAW:single-enforcer] Only this declaration changes renderer.
          // Let the presenter retain the visible rows before closing the
          // feed, even if agent output reaches the terminal before the bar.
          detach(terminal);
          notify();
        } else if (!surface.terminal && (event.kind === "world-state" ||
            event.kind === "config" || event.kind === "session-config" ||
            event.kind === "effect-done" || result.stored.length)) notify();
      }
      return { ...result, subscriptions: { ...result.subscriptions, lanes: {} } };
    },
  }), undefined, { attach: (reader, choice) => { read = reader; animation = choice; }, traceRuns });
  const pageDaemon = createDaemon({
    region: systemRegion(),
    ...adapters,
    renderer,
    viewing: (id): boolean => current.world === world && id === (live?.id ?? sessionId),
    transcriptParser: () => inProcessParser(),
    paths,
    host,
    bundle: {
      digest: null,
      path: "/app/dist/index.mjs",
      node: [],
      entry: "/app/dist/index.mjs",
      targets: [],
    },
    rendererName: DEFAULT_RENDERER_NAME,
    probe: world.probe,
    // Its picks and history live only as long as the page.
    sessionStorage: () => ephemeralSessionStorage(),
    sessionBook: () => ephemeralSessionFile(),
    memoryLimitBytes: memoryLimitBytes(host.env),
    clock: world.clock,
    exit: (code) => {
      throw new Error(`the page's daemon asked to exit ${code}`);
    },
  }).serve();
  return { world, env, daemon: pageDaemon, tree: authoringTree(locations(host)),
    detach, get surface() { return surface; },
    showing(shown: boolean) {
      visible = shown;
      if (!visible) detach();
    },
    async terminal(session: ReturnType<typeof sessionIdOf>) {
      if (!visible) throw new Error("This terminal is hidden.");
      const reader = feed ??= followTerminal(pageDaemon, session, notify, owner =>
        daemon({ v: PROTOCOL_VERSION, kind: "pointer", sessionId: session, owner }));
      try {
        return await reader.read();
      } catch (error) {
        // A refused subscription cannot publish a recovery. The next
        // draw can acquire a fresh reader for this same renderer.
        if (reader === feed) {
          reader.close();
          feed = undefined;
          surface.hover = null;
        }
        throw error;
      }
    },
    hover(action: string | null): void | Promise<void> {
      if (surface.hover === action) return;
      surface.hover = action;
      if (surface.terminal) return feed?.hover(action);
      notify();
    },
    publish, animation: (id: Parameters<SwitchChoice>[0]) => animation(id), read: (...args: Parameters<WindowReader>) => read(...args),
    submitted: undefined as {key:string; width: number; ready:Promise<void>} | undefined,
  };
}

let current = preview();
let live: LiveSession | undefined;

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
  endHold = 0;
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
  const started = Math.floor(clockAt(0));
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
        input_tokens: Math.min(tokens, 2000),
        cache_creation_input_tokens: Math.min(4000, Math.max(0, tokens - 2000)),
        cache_read_input_tokens: Math.max(0, tokens - 6000),
      },
    },
    rate_limits: {
      five_hour: {
        used_percentage: fiveHour,
        resets_at: started + 2 * 3600 + 17 * 60,
      },
      seven_day: {
        used_percentage: moment.sevenDay,
        resets_at: started + 4 * 86400,
      },
    },
  };
}

async function daemon(
  request: ReaderRenderRequest | ClickRequest | PointerRequest,
): Promise<Extract<Response, { ok: true }>> {
  // In the page there is no socket, so no reply timer to have fired, and the
  // answer in hand is the one the page draws.
  const { daemon: pageDaemon } = current;
  const { resp, settled } = await pageDaemon.reply(
    request,
    () => false,
    pageDaemon.stats.accept(),
    () => false,
  );
  // [LAW:one-source-of-truth] A hook supplies context. Only the displayed
  // view can accept the animation clocks, gestures and layout of a frame.
  settled(request.kind === "render" ? supersededBecause("presented by the page") : TAKEN);
  if (!resp.ok) throw new Error(`${resp.error} (${resp.code})`);
  return resp;
}

// The Frame the daemon draws at `size`.
async function submit(size: Size) {
  const hook = live?.hook() ?? hookData();
  const resp = await daemon({
    v: PROTOCOL_VERSION,
    kind: "render",
    encoding: "frame",
    ...keyedEnvironment(current.env),
    hookData: hook,
    args: ["cc-candybar"],
    cwd: hook.cwd,
    termCols: size.width,
    termRows: size.rows,
  });
  if (!("frame" in resp))
    throw new Error(`a render answered no frame: ${JSON.stringify(resp)}`);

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
  // [LAW:effects-at-boundaries] Match a single named action to a capability
  // of this session. The page never executes a command line from a link.
  const [effect] = effects;
  if (effects.length === 1 && effect?.verb === VERB_RUN) {
    const [session,name] = effect.args;
    const run = session && name && live?.action(session,name);
    if (run) {
      run();
      return null;
    }
  }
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

async function display(size: Size) {
  const owner = live?.id ?? sessionId;
  const page = current;
  const session = sessionIdOf(owner);
  // [LAW:no-ambient-temporal-coupling] Context changes independently of
  // paint. A late answer can only open the view of its original session.
  const key = [size.width, size.rows, serial, t, JSON.stringify(trial)].join("/");
  if (page.submitted?.key !== key) {
    // A retained answer at a different width cannot own this grid's targets.
    if (page.surface.terminal && page.submitted?.width !== size.width) page.detach();
    page.submitted = {key, width: size.width, ready:submit(size)};
  }
  const submission=page.submitted;
  try {
    await submission.ready;
  } catch (error) {
    if(page.submitted===submission) page.submitted=undefined;
    throw error;
  }
  if (page !== current) throw new Error("This guide session has closed.");
  const surface = page.surface;
  const currentView = () => page === current && page.surface === surface;
  function picture(
    drawn: ReturnType<typeof page.publish>,
    presentation: Pick<Display, "ansi" | "beginWrite" | "commit" | "window">,
  ): Display {
    const source = currentConfig();
    const lines = cells(drawn, owner);
    return {
      pending: drawn.pending,
      entrance: (name, seed) => fitStartup(drawn, name, seed, size.width),
      lines, fragments: fragments(drawn, lines, source, page.tree), source, current: currentView,
      lifetime: surface.lifetime.signal, transitions: drawn[transitions], switchAnimation: page.animation(session),
      get destination() { return surface.destination; },
      ...presentation,
    };
  }
  if (surface.terminal) {
    const frame = await page.terminal(session);
    surface.lifetime.signal.throwIfAborted();
    if (!frame) throw new Error("This terminal feed has closed.");
    return picture(frame.cells, { ansi: frame.ansi, beginWrite: frame.beginWrite, commit: frame.commit });
  }
  const view = page.read(session, readingsAt(page.world.clock), {gestures: WINDOW_GESTURES, hover: surface.hover});
  if (!view) throw new Error("The browser renderer has no session to display.");
  const drawn = page.publish(view.frame, {renderer: DEFAULT_RENDERER_NAME, session});
  // [LAW:no-ambient-temporal-coupling] Inspect replaces the DOM controls
  // without changing the view. Its first paint still belongs to this draw.
  let painted: ReturnType<typeof panelRows> | undefined;
  return picture(drawn, {
    ansi: () => composeBar(drawn),
    commit: () => { if (currentView()) view.commit(page.daemon.acknowledgeDisplayed); },
    window: {
      preview: view.preview,
      get painted() { return painted; },
      nextChangeMs: () => (drawn.nextChange - instantAt(page.world.clock))*1000,
      sample() {
        if (!currentView()) return;
        const at = instantAt(page.world.clock);
        const next = view.sample?.(at);
        if (!next) return;
        const rows = panelRows(next);
        return { rows, nextChangeMs: (next.nextChange-at)*1000, commit() {
          if (currentView()) painted = rows;
        } };
      },
    },
  });
}

// ── The player ──
type Listener = (state: Playback | null) => void;
const listeners = new Set<Listener>();
const notify = (): void => {
  if (live) {
    for (const listener of listeners) listener(null);
    return;
  }
  const index = Math.max(0, applied - 1);
  const { caption } = STEPS[index]!;
  const state = {
    prompt, seconds: t, speed,
    caption: trial ? "Testing a different usage level. Play to resume the sample." : caption,
    usage: usageNow(), adjusting: trial !== null,
    playing,
  };
  for (const l of listeners) l(state);
};

let lastNotified = 0;
// The scenario moves by the time that actually passed (a background tab's timers
// are throttled), at the chosen speed; paused, it does not move.
let lastTick = performance.now();
// Playing, the scenario advances; at the end it holds the last frame, then goes round again.
// Returns whether a step happened.
function advance(elapsed: number): boolean {
  if (t >= DURATION) {
    endHold += elapsed * 1000;
    if (endHold < PAUSE_AT_END_MS) return false;
    startAt(0);
    return true;
  }
  t = Math.min(DURATION, t + elapsed * speed);
  const before = applied;
  while (applied < STEPS.length && STEPS[applied]!.at <= t)
    happen(STEPS[applied++]!);
  return applied !== before;
}

// Settle elapsed time at the old speed before changing playback state.
// A throttled timer must not charge the next play for a long pause.
function tick(): boolean {
  const now = performance.now();
  const elapsed = (now - lastTick) / 1000;
  lastTick = now;
  return !live && playing && advance(elapsed);
}

setInterval(() => {
  const stepped = tick();
  // [LAW:no-ambient-temporal-coupling] One cadence for the player and the
  // daemon's own clocks and watchers. They keep reporting while replay is paused.
  if (!live && (stepped || Date.now() - lastNotified >= 1000)) {
    lastNotified = Date.now();
    notify();
  }
}, TICK_MS);

startAt(0);

// A replacement starts with no menu or unsaved picks that could mask a file
// setting. Seeking a different step in the same session preserves both.
function newSession(start?: number | LiveSource): void {
  const previous = current;
  const retired = start === undefined ? undefined : live;
  if (start !== undefined) {
    playing = false;
    trial = null;
    if (typeof start === "number") {
      live = undefined;
      startAt(start);
    } else {
      live = new LiveSession(start);
    }
  }
  previous.detach();
  current = preview(live?.project.root);
  void previous.daemon.close()
    .then(() => retired?.project.close())
    .catch(error => console.error("Closing the previous preview failed", error));
  notify();
}

export const guide: Guide = {
  showing(visible) {
    current.showing(visible);
  },
  hover(action) {
    return current.hover(action);
  },
  landscape: __LANDSCAPE__,
  duration: DURATION,
  scenario: {
    subscribe: (l: Listener) => {
      listeners.add(l);
      notify();
      return () => listeners.delete(l);
    },
    play: () => {
      tick();
      trial = null;
      playing = true;
      notify();
    },
    pause: () => {
      tick();
      playing = false;
      notify();
    },
    replay: () => {
      lastTick = performance.now();
      trial = null;
      startAt(0);
      playing = true;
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
      tick();
      speed = n;
      notify();
    },
  },
  render: display, activate,
  bindActions(actions) {
    if (!live) throw new Error("Open a live project to handle actions.");
    return live.bindActions(actions);
  },
  themes, segments, describe, changeRow, download,
  installPlugin,
  setData(name,text) {
    current.daemon.written(setData(name,text));
  },
  setQwenModel(model) {
    if (live?.source !== "qwen") throw new Error("Open Afterglow before choosing a model.");
    live.setQwenModel(model);
    serial++;
    notify();
  },
  record(events) {
    if (!live) throw new Error("Open a live session before recording activity.");
    live.append(events);
    serial++;
    notify();
  },
  apply(text, start) {
    const warnings = inspectConfig(text, current.world);
    writeConfig(text);
    newSession(start);
    return warnings;
  },
};
