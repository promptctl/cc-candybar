// The rig for a test that clicks the settings menu's controls through the real
// handlers and follows the user's config file through what its clicks write. It
// parses the config's text through the real cascade (merged on the bundled
// default, validated — which is where the settings menu is synthesized) and
// gates each click by the config it then holds, so a test reads the bar a
// running daemon would produce.
//
// [LAW:one-source-of-truth] exception: this rig assembles parse → store →
// registry → compile → draw itself. `buildRig` (rig.ts) is the assembly a test
// that draws and clicks is meant to share, and `sessionBar`
// (scripts/lib/draw-fixtures/session-bar.ts) the one that draws the bundled bar
// under picks set straight on the session, with no click path and no config
// file. What this rig does that `buildRig` does not sits around the assembly:
// it rebuilds the whole entry from the file when a click's write lands, so the
// next render is of what the click wrote; it draws under the strip options the
// session's settings resolve to, on a payload carrying what the daemon
// publishes beside them (drafts against the file, undo depth, lane feeds, tmux
// pane, displays, who is drawing); and it keeps the click path's log and each
// reload. None of that needs an assembly of its own. Its assembly differs from
// `buildRig`'s today: this store is on the system clock, each load parses and
// compiles alone, a draw hands in no host readings and the sources read session
// state past any open edit; `buildRig`'s store is on a held clock, its rigs
// share one parse and one compile of a source, its draw reads the session's
// environment and its sources read through the open edit. Rebuilding this rig
// on `buildRig` moves each of those under every case drawn through it.

import { wholeBar } from "../../src/config/view-level";
import { withoutCheckout } from "./working-directory";
import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { NO_PROJECT } from "./no-project";
import type { Frame } from "../../src/render/frame";
import { linkUrls } from "./frame";
import type { DurableConfig } from "./durable-config";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { loadConfigSource } from "../../src/config/dsl-loader";
import { SessionState } from "../../src/renderer/session-state";
import { SourceRegistry } from "../../src/var-system/sources";
import { VariableStore } from "../../src/var-system/store";
import { registerDslConfig } from "../../src/dsl/render";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import {
  effectiveInputs,
  renderOptionsOf,
  type PayloadDisplays,
} from "../../src/renderer/render-payload";
import { resolveEffectiveGlobals } from "../../src/config/effective-globals";
import type { VerbContext } from "../../src/renderer/verbs";
import {
  fileHeldSettings,
  settingCounts,
} from "../../src/renderer/setting-drafts";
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
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { instantOf, type Instant } from "../../src/utils/instant";
import {
  UNFOLLOWED_FEEDS,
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
  // every render's payload carries.
  displays: PayloadDisplays;
} {
  const sessionState = new SessionState();
  durable?.write(source);
  if (durable === undefined) recordRender(sessionState, SID);
  else durable.seedOrigin(sessionState, SID);
  // Everything the daemon's cache entry holds for one config — rebuilt whole
  // on a reload, the old registry disposed once the new one is built.
  const load = (text: string) => {
    const config = parseAndValidate(
      "<user>",
      text,
      ALLOWED,
      DEFAULT_DSL_CONFIG,
    );
    const store = new VariableStore(systemTimekeeper);
    const registry = new SourceRegistry({
      store,
      region: SAMPLE_REGION,
      defaultEmptyValue: "",
      sessionState,
    });
    const compiled = registerDslConfig(
      config,
      registry,
      withoutCheckout("/tmp"),
    );
    // What the render cache reads off the file's raw parse (render.ts).
    const fileHeld = fileHeldSettings(
      loadConfigSource(
        "<user>",
        "user",
        text,
        DEFAULT_DSL_CONFIG,
        NO_PROJECT,
        ALLOWED,
      ).raw,
    );
    return { config, store, registry, compiled, fileHeld };
  };
  let entry = load(source);
  let tmuxPane = "";
  let candybarBin = "";
  let displays: PayloadDisplays = { ...NO_DISPLAY_ISSUES, attached: false };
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
      configFor: () => entry.config,
    },
  );
  onLanded(ctx, () => {
    reloads.push({
      text: durable!.text()!,
      picks: Object.fromEntries(
        ["theme", "style", "padding"].map((k) => [k, sessionState.get(SID, k)]),
      ),
    });
    const next = load(durable!.text()!);
    entry.registry.dispose();
    entry = next;
  });
  return {
    get config() {
      return entry.config;
    },
    get tmuxPane() {
      return tmuxPane;
    },
    get displays() {
      return displays;
    },
    set displays(facts: PayloadDisplays) {
      displays = facts;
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
      const { config, compiled, store, registry } = entry;
      // [LAW:one-source-of-truth] The daemon's own projection (draw-bar.ts): one
      // `resolveEffectiveGlobals` over the session's picks feeds the payload's
      // `.effective` labels, the render options and the selection, through the
      // same `effectiveInputs`/`renderOptionsOf` and the resolution itself, so a preset
      // that pins a global reaches this bar exactly as it reaches the daemon's.
      // `.preset.customized` is the one fact not mirrored: the daemon reads it
      // off the render cache's raw parse, which this rig does not keep, so the
      // rig answers that the file authors no preset's root, and every bar it
      // draws carries `false` there.
      const sessionPick = (key: string): string | null =>
        sessionState.get(SID, key);
      const effective = resolveEffectiveGlobals(
        config,
        sessionPick,
        () => false,
      );
      return drawPayload(
        config,
        compiled,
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
            entry.fileHeld,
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
          displays,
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
    dispose: () => entry.registry.dispose(),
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
