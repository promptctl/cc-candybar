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
import {
  URL_SCHEME,
  VERB_COPY,
  VERB_COPY_DIAGNOSTIC,
  VERB_COPY_PANEL,
  VERB_DISPATCH,
  VERB_RUN,
} from "../src/click/wire";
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
  ACTS_ON_DESKTOP,
  PROTOCOL_VERSION,
  URL_FRAME_KIND,
  URL_FRAME_VERSION,
  type ClickRequest,
  type PointerRequest,
  type ReaderRenderRequest,
  type Response,
} from "../src/daemon/foundations/protocol";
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
import { cellLink, cells, changeRow, describe, download, inspectConfig, segments, themes } from "./preview";
import { readDrawnLink } from "../src/renderer-interface/wire-parse.generated";
import { lineOf } from "../src/renderer-interface/wire-read";
import { publishLink, publishingFrames } from "../src/daemon/foundations/frame-publication";
import { linkSignerOver } from "../src/click/link-signer";
import { sessionIdOf } from "../src/daemon/foundations/session-id";
import type { WindowReader, SwitchChoice } from "../src/renderer/main";
import { panelRows } from "../src/bar-window/panel-rows";
import { panelViewOf } from "../src/renderer/panel-view";
import { readingsAt } from "../src/utils/instant";
import { WINDOW_GESTURES } from "../src/bar-window/page-engine";
import { sameHover, type Hover } from "../src/click/gesture";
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
    pointer: { hover: null } as Hover,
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
  const signer = linkSignerOver(adapters.linkKey);
  const publish = publishingFrames(signer);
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
          surface.pointer = { hover: null };
        }
        throw error;
      }
    },
    hover(pointer: Hover): void | Promise<void> {
      if (!surface.terminal || sameHover(surface.pointer, pointer)) return;
      surface.pointer = pointer;
      return feed?.hover(pointer);
    },
    publish, signer, animation: (id: Parameters<SwitchChoice>[0]) => animation(id), read: (...args: Parameters<WindowReader>) => read(...args),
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

// Rewrite a verified dispatch link by omitting only the `e` entries handled
// locally in the browser, preserving `does`, `animate`, `from.*`, and every
// remaining effect verbatim.
function withoutHandledEffects(
  href: string,
  handledIndices: ReadonlySet<number>,
): string {
  const prefix = `${URL_SCHEME}://${VERB_DISPATCH}/`;
  const params = new URLSearchParams(href.slice(prefix.length));
  const kept = new URLSearchParams();
  let index = 0;
  for (const [key, value] of params) {
    if (key === "e") {
      if (!handledIndices.has(index)) kept.append(key, value);
      index++;
    } else {
      kept.append(key, value);
    }
  }
  return `${prefix}${kept.toString()}`;
}

// A click carrying a verb that acts on the machine (HOST_VERBS) is never sent
// to the daemon, as on any bar driven outside a real session. Copies use the
// page's own clipboard, and bound local `run` actions execute in-browser while
// any sibling daemon effects (e.g. `do: [run, view]`) still reach the daemon.
async function activate(url: string): Promise<string | null> {
  // [LAW:single-enforcer] Verify the link's HMAC before running any bound
  // local capability, writing to the clipboard, or re-signing sibling effects.
  const opened = current.signer.openLink(url);
  if (opened.kind === "failed") return opened.reason;
  const effects = effectsOf(url);
  // [LAW:effects-at-boundaries] Match named `run` actions to capabilities bound
  // by this session; the page never executes a command line from a link.
  const localRuns: Array<() => void> = [];
  const handledIndices = new Set<number>();
  const remaining: typeof effects = [];
  effects.forEach((effect, index) => {
    if (effect.verb === VERB_RUN) {
      const [session, name] = effect.args;
      const run = session && name && live?.action(session, name);
      if (run) {
        localRuns.push(run);
        handledIndices.add(index);
        return;
      }
    }
    remaining.push(effect);
  });
  const targetUrlForRemaining = () =>
    handledIndices.size === 0
      ? url
      : current.signer.signLink(
          withoutHandledEffects(opened.value.href, handledIndices),
          opened.value.source,
        );
  const host = remaining.filter((e) => HOST_VERBS.has(e.verb));
  if (host.length > 0) {
    if (remaining.every((e) => e.verb === VERB_COPY)) {
      for (const run of localRuns) run();
      return await copy(remaining.map((e) => e.args.join("/")).join("\n"));
    }
    if (
      remaining.every(
        (e) => e.verb === VERB_COPY_PANEL || e.verb === VERB_COPY_DIAGNOSTIC,
      )
    ) {
      for (const run of localRuns) run();
      try {
        const handled = await current.daemon.handle(
          {
            kind: "url",
            frame: {
              kind: URL_FRAME_KIND,
              urlV: URL_FRAME_VERSION,
              url: targetUrlForRemaining(),
              actsOn: ACTS_ON_DESKTOP,
            },
          },
          () => false,
          current.daemon.stats.accept(),
          () => false,
        );
        if (handled.kind === "url" && handled.told.when === "landed") {
          const { resp, settled } = await handled.told.land();
          settled(TAKEN);
          if (!resp.ok) return `${resp.error} (${resp.code})`;
          const texts =
            "desktopActs" in resp && resp.desktopActs
              ? resp.desktopActs
                  .filter((act) => act.kind === "copy")
                  .map((act) => act.text)
              : [];
          const desktopError =
            "desktopError" in resp && resp.desktopError
              ? resp.desktopError
              : null;
          if (texts.length > 0) {
            const copyError = await copy(texts.join("\n"));
            return copyError ?? desktopError;
          }
          return desktopError;
        }
        if (handled.kind === "url" && handled.told.when === "at-once") {
          await handled.told.land();
          return handled.told.verdict.ok
            ? null
            : `${handled.told.verdict.error} (${handled.told.verdict.code})`;
        }
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    }
    return `not sent: on a real machine this ${host.map((e) => HOST_VERBS.get(e.verb)).join(", ")}`;
  }
  for (const run of localRuns) run();
  if (remaining.length === 0) return null;
  let refused: string | null = null;
  try {
    await daemon({
      v: PROTOCOL_VERSION,
      kind: "click",
      url: targetUrlForRemaining(),
    });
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
  function inspected(
    drawn: ReturnType<typeof page.publish>,
    rows: Display["rows"],
    ansi = () => composeBar(drawn),
  ) {
    const source = currentConfig();
    const lines = cells(drawn, rows, owner);
    return {
      rows, lines, source, fragments: fragments(drawn, lines, source, page.tree),
      pending: drawn.pending, transitions: drawn[transitions], ansi,
    };
  }
  function picture(
    frame: ReturnType<typeof inspected>,
    presentation: Pick<Display, "beginWrite" | "commit" | "window">,
  ): Display {
    return {
      ...frame,
      current: currentView,
      lifetime: surface.lifetime.signal,
      // [LAW:no-ambient-temporal-coupling] The same action can choose
      // the next renderer and its animation after this frame was fitted.
      get switchAnimation() { return page.animation(session); },
      get destination() { return surface.destination; },
      ...presentation,
    };
  }
  if (surface.terminal) {
    const frame = await page.terminal(session);
    surface.lifetime.signal.throwIfAborted();
    if (!frame) throw new Error("This terminal feed has closed.");
    const rows = panelRows(frame.cells, { controls: true });
    return picture(inspected(frame.cells, rows, frame.ansi), {
      beginWrite: frame.beginWrite,
      commit: frame.commit,
    });
  }

  // [LAW:effects-at-boundaries] The panel and the guide's daemon have
  // different performance clock origins. The panel uses absolute milliseconds.
  const now = () => performance.timeOrigin + page.world.clock.monotonic();
  const issuer = { renderer: DEFAULT_RENDERER_NAME, session };
  function fit(pointer: Hover) {
    surface.lifetime.signal.throwIfAborted();
    const readings = readingsAt(page.world.clock);
    const sampledAt = performance.timeOrigin + readings.tick * 1000;
    const draw = page.read(session, readings, { gestures: WINDOW_GESTURES, ...pointer });
    if (!draw) throw new Error("The browser renderer has no session to display.");
    const view = panelViewOf({ draw, anchor: { at: readings.at, local: sampledAt } }, {
      sampledAt,
      now,
      switchAnimation: page.animation(session),
      commit(fitted) {
        if (currentView()) fitted.commit(page.daemon.acknowledgeDisplayed);
      },
    });
    // [LAW:one-source-of-truth] A hover or deadline can also change the
    // reading under a control. Inspect that exact fit.
    const details = inspected(page.publish(draw.frame, issuer), view.rows);
    return {
      details,
      view: { ...view, lines: details.lines, fragments: details.fragments, ansi: details.ansi },
    };
  }
  const first = fit(surface.pointer);
  // [LAW:no-ambient-temporal-coupling] Reuse Inspect's fit on first paint
  // only while both its pointer and its deadline still match the panel.
  let fresh = true;
  return picture(first.details, {
    commit() {
      fresh = false;
      first.view.commit();
    },
    window: {
      session,
      view(pointer) {
        const reuse = fresh && currentView() && sameHover(pointer, surface.pointer) &&
          now() < first.view.sampledAt + first.view.nextChangeMs;
        fresh = false;
        return reuse ? first.view : fit(pointer).view;
      },
      link(target) {
        const url = publishLink(lineOf(readDrawnLink)(target), page.signer, issuer);
        return cellLink(url, session);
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
  hover(pointer) {
    return current.hover(pointer);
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
