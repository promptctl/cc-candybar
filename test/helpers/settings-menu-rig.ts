// The rig for a test that clicks the settings menu's controls through the real
// handlers and follows the user's config file through what its clicks write. It
// parses the config's text through the real cascade (merged on the bundled
// default, validated — which is where the settings menu is synthesized) and
// gates each click by the config it then holds, so a test reads the bar a
// running daemon would produce.
//
// [LAW:one-source-of-truth] The production cache selects the session's
// compile when a click changes the layout without writing a file.
import { RenderCache, SOURCES_NOTHING } from "../../src/renderer/render-cache";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { viewFacts } from "../../scripts/lib/draw-fixtures/view-facts";
import { originOf } from "./config-host";
import { snapshotOf } from "./main-renderer";
import { QUIET_OBSERVERS } from "./quiet-observers";
import { locs } from "./host";
import { wholeBar } from "../../src/config/view-level";
import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import type { Frame } from "../../src/render/frame";
import { linkUrls } from "./frame";
import type { DurableConfig } from "./durable-config";
import { SessionState } from "../../src/renderer/session-state";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import {
  effectiveInputs,
  renderOptionsOf,
  type PayloadDisplays,
} from "../../src/renderer/render-payload";
import {
  declaredLane,
  resolveEffectiveGlobals,
} from "../../src/config/effective-globals";
import type { VerbContext } from "../../src/renderer/verbs";
import { settingCounts } from "../../src/renderer/setting-drafts";
import {
  linkClick,
  landsAt,
  ringKeyOf,
  CLICK_VERBS,
  testVerbContext,
  verbContextWith,
  effectsOf,
  recordRender,
  onLanded,
} from "./click";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { instantOf, type Instant } from "../../src/utils/instant";
import {
  UNFOLLOWED_FEEDS,
  declaredRenderer,
  type Drawing,
  type LaneFeeds,
} from "../../src/config/lanes";
import { layerFlags } from "../../src/config/layer-role";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { sharedMenuStateKey } from "../../src/config/menu-keys";

export const ALLOWED = new Set(listResolvablePaletteNames());
export const SID = sessionIdOf("settings-ui-aok-3");

// The config that motivated the whole epic: a `root` naming two segments and
// nothing else. It declares no actions, no menu, no drawer — every control
// a test asserts on over it arrives because the settings menu is synthesized
// into EVERY root, which is precisely the claim under test.
export const TWO_SEGMENT_ROOT = `{
  globals: {},
  root: { h: ['directory', 'model'] },
}`;

// A user preset that pins a display global, named by the file's own globals,
// so the preset is in force with nothing picked.
export const PINNING_PRESET_NAMED = `{
  globals: { preset: 'narrow' },
  presets: { narrow: { globals: { endcaps: 'capsule' } } },
  root: { h: ['directory', 'model'] },
}`;

// `durable`, when given, is the session's config file: the rig writes `source`
// there and records the render origin a durable click resolves it from — the
// same two facts a real render leaves behind for a real click. Without one the
// rig records a plain render origin, since every click resolves its config
// from the session's last render.
// What a test says of the session's displays: the host's observations and
// the attach launcher's, without what the rig derives (statusline, renderer).
export type RigDisplays = Omit<
  PayloadDisplays,
  "statusline" | "declaredRenderer"
>;

export function settingsMenuRig(
  source: string,
  durable?: DurableConfig,
  width: number = Number.POSITIVE_INFINITY,
): {
  readonly config: ValidatedConfig;
  sessionState: SessionState;
  logs: string[];
  // One entry per reload, holding the file text and the session's picks at the
  // moment it ran — so a test can pin how many reloads a click cost and that
  // the picks were still held while the file reloaded.
  reloads: { text: string; picks: Record<string, string | null> }[];
  render: (feeds?: LaneFeeds, at?: Instant, drawing?: Drawing) => Frame;
  click: (url: string) => Promise<void>;
  dispose: () => void;
  // The tmux pane the session's client reports it runs in, "" outside tmux —
  // the `tmux.pane` input every render's payload carries.
  tmuxPane: string;
  // The `cc-candybar` the session's client names, "" for a client that names
  // none — the `candybarBin` input every render's payload carries.
  candybarBin: string;
  // What the host observes of the session's displays — the `displays`
  // every render's payload carries, beside what the rig derives of the
  // session's agent.
  displays: RigDisplays;
  // Whether the session's agent shows its statusline: true for an agent
  // that spawns its statusline client, false for a feeder's.
  statusline: boolean;
} {
  const sessionState = new SessionState();
  durable?.write(source);
  if (durable === undefined) recordRender(sessionState, SID);
  else durable.seedOrigin(sessionState, SID);
  const origin = originOf("/tmp", "/tmp");
  const facts = viewFacts(origin.cwd, SID);
  const cache = new RenderCache(
    {
      clock: systemTimekeeper,
      region: SAMPLE_REGION,
      locations: locs(),
      sessionState,
      source: SOURCES_NOTHING,
      editRevision: () => null,
    },
    { budgetBytes: byteCountOf(1024 ** 3), observers: QUIET_OBSERVERS },
  );
  const load = (text: string) => {
    try {
      cache.configure(origin, snapshotOf(text));
      const entry = cache.getOrCreate(origin);
      if (entry.lastError !== null) throw new Error(entry.lastError);
      const issue = entry.state.broken[0] ?? entry.state.dropped[0];
      if (issue) throw issue;
      return entry;
    } catch (error) {
      cache.close();
      throw error;
    }
  };
  const entry = load(source);
  let tmuxPane = "";
  let candybarBin = "";
  let displays: RigDisplays = { ...NO_DISPLAY_ISSUES, attached: false };
  let statusline = true;
  const logs: string[] = [];
  const reloads: { text: string; picks: Record<string, string | null> }[] = [];
  const ctx: VerbContext = verbContextWith(
    testVerbContext(
      sessionState,
      durable?.historyFor,
      undefined,
      durable?.host,
    ),
    {
      log: (_level, msg) => logs.push(msg),
      configFor: () => entry.state.config,
    },
  );
  onLanded(ctx, () => {
    reloads.push({
      text: durable!.text()!,
      picks: Object.fromEntries(
        ["theme", "style", "padding"].map((k) => [k, sessionState.get(SID, k)]),
      ),
    });
    load(durable!.text()!);
  });
  return {
    get config() {
      return entry.state.config;
    },
    get tmuxPane() {
      return tmuxPane;
    },
    get displays() {
      return displays;
    },
    set displays(facts: RigDisplays) {
      displays = facts;
    },
    get statusline() {
      return statusline;
    },
    set statusline(shown: boolean) {
      statusline = shown;
    },
    set tmuxPane(pane: string) {
      tmuxPane = pane;
    },
    get candybarBin() {
      return candybarBin;
    },
    set candybarBin(command: string) {
      candybarBin = command;
    },
    sessionState,
    logs,
    reloads,
    render: (
      feeds = UNFOLLOWED_FEEDS,
      at = instantOf(new Date()),
      drawing: Drawing = { by: "request", client: "statusline" },
    ) => {
      using reference = cache.referenceSession(origin, facts);
      const { program, store, registry } = reference.view;
      const { config, fileHeldSettings } = reference.state;
      // [LAW:one-source-of-truth] The daemon's own projection (draw-bar.ts): one
      // `resolveEffectiveGlobals` over the session's picks feeds the payload's
      // `.effective` labels, the render options and the selection, through the
      // same `effectiveInputs`/`renderOptionsOf` and the resolution itself, so a preset
      // that pins a global reaches this bar exactly as it reaches the daemon's.
      const sessionPick = (key: string): string | null =>
        sessionState.get(SID, key);
      const effective = resolveEffectiveGlobals(config, sessionPick, (preset) =>
        reference.state.authoredRoots.has(preset),
      );
      return drawPayload(
        config,
        program.compiled,
        store,
        registry,
        {
          hook_event_name: "Status",
          session_id: SID,
          cwd: "/tmp",
          model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
          workspace: {
            current_dir: "/tmp",
            project_dir: "/tmp",
            added_dirs: [],
          },
          ...effectiveInputs(effective),
          // The daemon derives these per render (draw-bar.ts) through the same
          // function.
          ...settingCounts(
            wholeBar(config),
            config,
            fileHeldSettings,
            sessionPick,
          ),
          picked: sessionState.picked(SID).size,
          layers: layerFlags(["user"]),
          // What the daemon publishes from the session's settings history.
          history: {
            undo: durable?.history(SID).past.length ?? 0,
            redo: durable?.history(SID).future.length ?? 0,
          },
          feeds,
          tmux: { pane: tmuxPane },
          candybarBin,
          // The daemon composes these from the session's agent and the lane
          // its whole bar declares (session-source.ts), by the same functions:
          // the rig's config is one level, so its globals are the whole bar's.
          displays: {
            ...displays,
            statusline,
            declaredRenderer: declaredRenderer(
              declaredLane(effective, statusline),
            ),
          } satisfies PayloadDisplays,
          // What the daemon sets beside the payload (draw-bar.ts).
          drawing,
        },
        at,
        renderOptionsOf(effective, width),
        effective,
      ).frame;
    },
    // The daemon's own path: the URL's verb — `dispatch` for a compound
    // click — looked up in the one table, so a click is one history step.
    click: async (url: string) => {
      const { verb, value } = linkClick(url);
      const handler = CLICK_VERBS.get(verb);
      if (!handler) throw new Error(`no handler for verb "${verb}"`);
      await handler(value, ctx);
    },
    dispose: () => cache.close(),
  };
}

// The affordances that write `key`, whatever verb carries them — the question
// a test asks of a bar is "does any click in this bar write X", never
// "which link is at position N".
// A config write names its layer before the key it writes.
const CONFIG_WRITES = new Set(["set-config", "step-config", "reset-config"]);
const keyOf = (e: { verb: string; args: readonly string[] }) =>
  e.args[CONFIG_WRITES.has(e.verb) ? 2 : 1];

export function writesTo(
  config: ValidatedConfig,
  rendered: Frame,
  key: string,
): string[] {
  return linkUrls(rendered).filter((u) => {
    try {
      return effectsOf(u).some(
        (e) => keyOf(e) === key || ringKeyOf(config, e) === key,
      );
    } catch {
      return false;
    }
  });
}

// The menu's tabs are one accordion key; a control is reachable only while its
// tab is open. Opens `tab` — found in the drawn links, never constructed —
// unless it already is.
const TAB_KEY = "candybar.tab";
export async function showTab(
  r: {
    render: () => Frame;
    click: (url: string) => Promise<void>;
    sessionState: SessionState;
    config: ValidatedConfig;
  },
  tab: string,
): Promise<void> {
  if (r.sessionState.get(SID, TAB_KEY) === tab) return;
  const url = linkUrls(r.render()).find((u) =>
    effectsOf(u).some((e) => landsAt(r.config, e, TAB_KEY, tab)),
  );
  if (url === undefined) throw new Error(`no tab writes ${TAB_KEY}=${tab}`);
  await r.click(url);
}

// The theme picker's gear (brandon-theme-swatch-8v9r): the style, variation
// and shade controls are behind it, beside the theme in 🎨 look.
export async function showGear(r: {
  render: () => Frame;
  click: (url: string) => Promise<void>;
  sessionState: SessionState;
  config: ValidatedConfig;
}): Promise<void> {
  await showTab(r, "look");
  if (r.sessionState.get(SID, PICKERS_KEY) === "gear") return;
  const url = linkUrls(r.render()).find((u) =>
    effectsOf(u).some((e) => landsAt(r.config, e, PICKERS_KEY, "gear")),
  );
  if (url === undefined)
    throw new Error("no link opens the theme picker's gear");
  await r.click(url);
}
// The theme picker, open: its label shows the theme in force beside its swatch.
export async function showThemePicker(r: {
  render: () => Frame;
  click: (url: string) => Promise<void>;
  sessionState: SessionState;
  config: ValidatedConfig;
}): Promise<void> {
  await showTab(r, "look");
  if (r.sessionState.get(SID, PICKERS_KEY) === "candybar.apply.theme") return;
  const url = linkUrls(r.render()).find((u) =>
    effectsOf(u).some((e) =>
      landsAt(r.config, e, PICKERS_KEY, "candybar.apply.theme"),
    ),
  );
  if (url === undefined) throw new Error("no link opens the theme picker");
  await r.click(url);
}
export const PICKERS_KEY = sharedMenuStateKey("candybar.pickers");
