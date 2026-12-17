import { wholeBar } from "../../src/config/view-level";
import { withoutCheckout } from "../helpers/working-directory";
import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
// [LAW:verifiable-goals] Acceptance for the settings menu's config controls —
// ONE control per setting (candybar-settings-ui-aok.3), every one of them a
// session pick that stays a DRAFT until it is saved (brandon-save-undo-bwi.hpi)
// — measured from a user config whose `root` is a single row of two segments,
// the shape that broke every interactive surface in the first place.
//
//   1. `save` is a marker action: `{ save: true }` and nothing else.
//   2. Every control writes the SESSION key; the only durable links on the bar
//      are the ↺ resets.
//   3. A pick is a draft: `💾 save N` appears, counting them, while the config
//      file is untouched; a pick back to the saved value is no draft at all.
//   4. Save writes every draft to the file in ONE edit, releases the picks, and
//      the cell is gone; a refused save keeps every draft and the file.
//   5. The controls are REACHABLE from that two-segment root: the menu the
//      user cannot delete carries them.
//   5b. Under a preset that pins a setting, a save lands in that preset's own
//      globals, so the bar the file alone renders draws the saved value.

import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { drawPayload } from "../../scripts/lib/draw-fixtures/draw-payload";
import { locs } from "../helpers/host";
import { unscriptedRuns } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { NO_PROJECT } from "../helpers/no-project";
import { textOf, type Frame } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { linkUrls } from "../helpers/frame";
import { durableConfig, type DurableConfig } from "../helpers/durable-config";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { TABS } from "../../src/config/menu-places";
import { POLLED, PRESET_DELETE_GLYPH } from "../../src/config/settings-menu";
import { ConfigError, loadConfigSource } from "../../src/config/dsl-loader";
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
import { type VerbContext } from "../../src/renderer/verbs";
import {
  fileHeldSettings,
  settingCounts,
} from "../../src/renderer/setting-drafts";
import { chmodSync } from "node:fs";
import { dirname } from "node:path";
import { linkClick, landsAt, ringKeyOf, CLICK_VERBS } from "../helpers/click";
import {
  testVerbContext,
  verbContextWith,
  effectsOf,
  recordRender,
} from "../helpers/click";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import type { ValidatedConfig } from "../../src/config/dsl-types";
import { instantOf, type Instant } from "../../src/utils/instant";
import {
  RENDERERS,
  RENDERER_NAMES,
  MOVING_FPS,
  type Renderer,
  UNFOLLOWED_FEEDS,
  type Drawing,
  type LaneFeeds,
} from "../../src/config/lanes";
import { RENDERER_HELP } from "../../src/help-text";
import { PER_RENDERER } from "../../src/config/globals-fields";
import { ANIMATION_SPEED_NAMES } from "../../src/themes/policy";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import { settingMenuPath } from "../../src/config/menu-places";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { layerFlags } from "../../src/config/layer-role";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { lastClickError } from "../../src/daemon/foundations/click-error";
import { onLanded } from "../helpers/click";
import { sharedMenuStateKey } from "../../src/config/menu-keys";
import { placementSettingKey } from "../../src/config/placement-identity";

const ALLOWED = new Set(listResolvablePaletteNames());
const SID = sessionIdOf("settings-ui-aok-3");

// The config that motivated the whole epic: a `root` naming two segments and
// nothing else. It declares no actions, no menu, no drawer — every control
// this file asserts on arrives because the settings menu is synthesized into
// EVERY root, which is precisely the claim under test.
const TWO_SEGMENT_ROOT = `{
  globals: {},
  root: { h: ['directory', 'model'] },
}`;

// [LAW:one-source-of-truth] One rig: parse the user file through the real
// cascade (merged on the bundled default, validated — which is where the
// settings menu is synthesized), and expose render/click over the real
// handlers, each click gated by the config the rig currently holds. Every
// assertion below reads the same bar a running daemon would produce.
// `durable`, when given, is the session's config file: the rig writes `source`
// there and records the render origin a durable click resolves it from — the
// same two facts a real render leaves behind for a real click. Without one the
// rig records a plain render origin, since every click resolves its config
// from the session's last render.
function rig(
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
      // off the render cache's raw parse, which this rig does not keep, and no
      // assertion here reads it.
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

function urlsOf(rendered: Frame): string[] {
  return linkUrls(rendered);
}

// The affordances that write `key`, whatever verb carries them — the question
// every assertion here asks is "does any click in this bar write X", never
// "which link is at position N".
// A config write names its layer before the key it writes.
const CONFIG_WRITES = new Set(["set-config", "step-config", "reset-config"]);
const keyOf = (e: { verb: string; args: readonly string[] }) =>
  e.args[CONFIG_WRITES.has(e.verb) ? 2 : 1];

function writesTo(
  config: ValidatedConfig,
  rendered: Frame,
  key: string,
): string[] {
  return urlsOf(rendered).filter((u) => {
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
async function showTab(
  r: {
    render: () => Frame;
    click: (url: string) => Promise<void>;
    sessionState: SessionState;
    config: ValidatedConfig;
  },
  tab: string,
): Promise<void> {
  if (r.sessionState.get(SID, TAB_KEY) === tab) return;
  const url = urlsOf(r.render()).find((u) =>
    effectsOf(u).some((e) => landsAt(r.config, e, TAB_KEY, tab)),
  );
  if (url === undefined) throw new Error(`no tab writes ${TAB_KEY}=${tab}`);
  await r.click(url);
}

// The theme picker's gear (brandon-theme-swatch-8v9r): the style, variation
// and shade controls are behind it, beside the theme in 🎨 look.
async function showGear(r: {
  render: () => Frame;
  click: (url: string) => Promise<void>;
  sessionState: SessionState;
  config: ValidatedConfig;
}): Promise<void> {
  await showTab(r, "look");
  if (r.sessionState.get(SID, PICKERS_KEY) === "gear") return;
  const url = urlsOf(r.render()).find((u) =>
    effectsOf(u).some((e) => landsAt(r.config, e, PICKERS_KEY, "gear")),
  );
  if (url === undefined)
    throw new Error("no link opens the theme picker's gear");
  await r.click(url);
}
// The theme picker, open: its label shows the theme in force beside its swatch.
async function showThemePicker(r: {
  render: () => Frame;
  click: (url: string) => Promise<void>;
  sessionState: SessionState;
  config: ValidatedConfig;
}): Promise<void> {
  await showTab(r, "look");
  if (r.sessionState.get(SID, PICKERS_KEY) === "candybar.apply.theme") return;
  const url = urlsOf(r.render()).find((u) =>
    effectsOf(u).some((e) =>
      landsAt(r.config, e, PICKERS_KEY, "candybar.apply.theme"),
    ),
  );
  if (url === undefined) throw new Error("no link opens the theme picker");
  await r.click(url);
}
const PICKERS_KEY = sharedMenuStateKey("candybar.pickers");

// ─── 1. The save marker ──────────────────────────────────────────────────────

describe("the save action", () => {
  const withActions = (actions: string) => `{
    actions: ${actions},
    segments: { d: { template: 'd' } },
    root: { h: ['d'] },
  }`;

  test("an authored save without a layer resolves to the user layer", () => {
    const config = parseAndValidate(
      "<test>",
      withActions(`{ s: { save: true } }`),
      ALLOWED,
    );
    expect(config.actions.s).toEqual({ save: true, layer: "user" });
  });

  test("a save carries nothing: any other value or key is a load error", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(`{ s: { save: 'theme' } }`),
        ALLOWED,
      ),
    ).toThrow(/save must be the literal true/);
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(`{ s: { save: true, key: 'theme' } }`),
        ALLOWED,
      ),
    ).toThrow(/Unknown key "key" on a save action/);
  });

  test("an action carrying persistWhen beside its arm is refused as two arms", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(
          `{ s: { set: 'theme', persist: 'palette', persistWhen: 'p', from: 'themes' } }`,
        ),
        ALLOWED,
      ),
    ).toThrow(/action must declare exactly one of:/);
  });

  test("persistWhen alone beside a set arm is an unknown key", () => {
    expect(() =>
      parseAndValidate(
        "<test>",
        withActions(`{ s: { set: 'theme', to: 'x', persistWhen: 'p' } }`),
        ALLOWED,
      ),
    ).toThrow(/Unknown key "persistWhen" on a set action/);
  });
});

// ─── 2–5. The menu, from a two-segment root ──────────────────────────────────

describe("the config menu, reached from a user config whose root is one row", () => {
  let r: ReturnType<typeof rig>;
  // A save edits the session's config file for real, so this suite hands the
  // rig a temp file (and a temp edit history) for the duration — never the
  // developer's own config.
  let durable: DurableConfig;

  beforeEach(async () => {
    durable = durableConfig("cc-candybar-settings-menu-");
    r = rig(TWO_SEGMENT_ROOT, durable);
    // Open the menu — the click a "🍫" tap dispatches, found in the drawn
    // links, never constructed, so this also proves it is REACHABLE.
    const menuToggle = writesTo(r.config, r.render(), "candybar.menu")[0];
    expect(menuToggle).toBeDefined();
    await r.click(menuToggle!);
  });
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  const wrapUrl = async (): Promise<string> => {
    await showTab(r, "config");
    return writesTo(r.config, r.render(), "autoWrap").find((u) => !isReset(u))!;
  };
  const paddingUp = async (): Promise<string> => {
    await showTab(r, "config");
    return linksOf(r.render()).find(
      (l) =>
        l.text === "▶" && effectsOf(l.url).some((e) => e.args[1] === "padding"),
    )!.url;
  };
  const saveUrl = (): string | undefined =>
    linksOf(r.render()).find((l) =>
      effectsOf(l.url).some((e) => e.verb === "save"),
    )?.url;

  test("each fade checkbox toggles just its renderer, even when another renderer draws", async () => {
    await showTab(r, "look");
    const picks = (name: string) => r.sessionState.get(SID, name);
    for (const [index, renderer] of RENDERER_NAMES.entries()) {
      const key = PER_RENDERER.transitions.key(renderer);
      const toggle = writesTo(r.config, r.render(), key).find((url) => !isReset(url))!;
      await r.click(toggle);
      expect(RENDERER_NAMES.map((name) => picks(PER_RENDERER.transitions.key(name)))).toEqual(
        RENDERER_NAMES.map((name, i) => i > index ? null : String(name === "native")),
      );
    }
  });

  test("effect checkboxes apply old links to the live set and save it in the order clicked", async () => {
    await showTab(r, "look");
    const open = linksOf(r.render()).find((item) => item.text === "✨ effect")!;
    await r.click(open.url);
    const before = r.render();
    const checkbox = (label: string) =>
      linksOf(before).find((item) => item.text === label)!.url;
    expect(textOf(before)).toContain("☑ none");
    const wheel = checkbox("☐ wheel");
    const shimmer = checkbox("☐ shimmer");
    await r.click(wheel);
    await r.click(shimmer);
    const both = textOf(r.render());
    expect(both).toContain("☑ 1 wheel");
    expect(both).toContain("☑ 2 shimmer");
    await r.click(wheel);
    expect(textOf(r.render())).toContain("☐ wheel");
    expect(textOf(r.render())).toContain("☑ 1 shimmer");
    await r.click(checkbox("☑ none"));
    expect(textOf(r.render())).toContain("☑ none");
    await r.click(shimmer);
    await r.click(wheel);
    await r.click(saveUrl()!);
    expect(durable.parsed().globals).toMatchObject({ effect: "shimmer+wheel" });
    expect(r.sessionState.get(SID, "effect")).toBeNull();
    // The menu shows the order the bar paints in, saved as clicked.
    const saved = textOf(r.render());
    expect(saved).toContain("☑ 1 shimmer");
    expect(saved).toContain("☑ 2 wheel");
  });

  test("every setting the menu owns is one control, reachable from that root", async () => {
    const tabs: string[] = [];
    for (const tab of ["look", "presets", "config"]) {
      await showTab(r, tab);
      tabs.push(textOf(r.render()));
    }
    const out = [
      ...tabs,
      (await showGear(r), textOf(r.render())),
      (await showThemePicker(r), textOf(r.render())),
    ].join("\n");
    // One labelled control each, named for what it sets.
    expect(out).toContain("◀ ▦ preset ▶"); // preset
    expect(out).toContain("🎨 theme ▀▀▀"); // theme, closed: its swatch
    expect(out).toContain("tokyo-night ▀▀▀"); // theme, open: its name too
    expect(out).toContain("◀ ◐ style ▀▀▀ ▶"); // style, behind the gear, with its swatch
    expect(out).toContain("◀ ✦ endcaps ▶"); // style
    expect(out).toContain("☑ wrap"); // autoWrap
    expect(out).toContain("padding 1"); // padding
    expect(out).not.toContain("update notice");
    // Nothing picked, nothing to save.
    expect(out).not.toContain("💾");
    expect(saveUrl()).toBeUndefined();
  });

  // The door's one line holds ◁, every tab, then ✎ arrange; look opens onto
  // one row of what the bar looks like — the theme and its gear, the endcaps,
  // and the effect — then a row of how and where it is drawn, then
  // each renderer's speed and fades; saves & presets holds the preset; wrap and padding
  // are in ⚙ config.
  test("the tabs share the door's line; each holds its own controls", async () => {
    const lines = (): string[] => textOf(r.render()).split("\n");
    // The cells of `line`, left to right, are `cells` in that order.
    const inOrder = (line: string | undefined, cells: readonly string[]) =>
      expect(cells.map((c) => line?.indexOf(c) ?? -1)).toEqual(
        cells
          .map((c) => line?.indexOf(c) ?? -1)
          .sort((a, b) => a - b)
          .filter((i) => i >= 0),
      );
    inOrder(lines()[0], [
      "◁",
      "🎨 look",
      "📚 saves & presets",
      "⚡ session",
      "⚙ config",
      "✎ arrange",
    ]);
    expect(lines()[1]).not.toMatch(/look|presets|session|config/);
    await showTab(r, "look");
    const look = lines();
    inOrder(look[1], [
      "🎨 theme ▀▀▀",
      "⚙",
      "◀ ✦ endcaps ▶",
      "✨ effect",
    ]);
    inOrder(look[2], ["📺 renderer"]);
    inOrder(
      look[3],
      RENDERER_NAMES.map((n) => `◀ ${RENDERERS[n].label} speed ▶`),
    );
    inOrder(look[4], [
      "☐ native statusline fade in/out",
      "☑ juiced statusline fade in/out",
      "☑ tmux pane fade in/out",
      "☑ WebKit window fade in/out",
    ]);
    expect(look.join("\n")).not.toMatch(/▦ preset|wrap|padding/);
    await showTab(r, "presets");
    const presets = lines();
    expect(presets[1]).toContain("◀ ▦ preset ▶");
    expect(presets.join("\n")).not.toMatch(/🎨 theme|endcaps|wrap/);
    await showTab(r, "config");
    expect(textOf(r.render())).toMatch(/☑ wrap[\s\S]*padding 1/);
  });

  // A bar too narrow for the door's line wraps it like any row, and an open
  // tab's body drops below the whole wrapped line, never between its parts.
  test("the door's line wraps at a narrow bar, and a tab's body drops below all of it", async () => {
    const narrow = rig(TWO_SEGMENT_ROOT, durable, 40);
    try {
      await narrow.click(
        writesTo(narrow.config, narrow.render(), "candybar.menu")[0]!,
      );
      // Everything the door's line holds, ✎ arrange last.
      const cells = [...TABS.map(({ label }) => label), "✎ arrange"];
      const lineOf = (lines: readonly string[], cell: string) =>
        lines.findIndex((l) => l.includes(cell));
      const closed = textOf(narrow.render()).split("\n");
      const doorLines = new Set(cells.map((c) => lineOf(closed, c)));
      // Every cell is drawn, and they no longer fit on one line.
      expect([...doorLines].every((i) => i >= 0)).toBe(true);
      expect(doorLines.size).toBeGreaterThan(1);
      await showTab(narrow, "look");
      const open = textOf(narrow.render()).split("\n");
      const lastDoorLine = Math.max(...cells.map((c) => lineOf(open, c)));
      expect(lineOf(open, "🎨 theme")).toBeGreaterThan(lastDoorLine);
    } finally {
      narrow.dispose();
    }
  });

  test("every control writes the session key; the only durable links are the ↺ resets", async () => {
    // Open the theme ring so its option cells render too.
    await showTab(r, "look");
    const themeMenu = writesTo(
      r.config,
      r.render(),
      sharedMenuStateKey("candybar.pickers"),
    ).find((u) =>
      effectsOf(u).some((e) =>
        landsAt(r.config, e, PICKERS_KEY, "candybar.apply.theme"),
      ),
    );
    await r.click(themeMenu!);
    const open = r.render();
    expect(writesTo(r.config, open, "theme").length).toBeGreaterThan(0);
    for (const url of linkUrls(open)) {
      const durableWrites = effectsOf(url).filter((e) =>
        ["set-config", "step-config", "ring-config"].includes(e.verb),
      );
      expect(durableWrites).toEqual([]);
    }
    expect(writesTo(r.config, open, "palette").every(isReset)).toBe(true);
  });

  test("a pick is a draft: the bar follows it, 💾 save counts it, the file is untouched", async () => {
    const before = durable.text();
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("☐ wrap");
    expect(textOf(r.render())).toContain("💾 save 1");
    await r.click(await paddingUp());
    expect(textOf(r.render())).toContain("💾 save 2");
    expect(durable.text()).toBe(before);
  });

  // brandon-save-undo-bwi.bcn: the bundled compact preset pins padding 0, so
  // the stepper starts from the 0 the bar shows, never top-level globals' 1.
  test("an unpicked padding steps from the value the session's preset shows", async () => {
    r.sessionState.set(SID, "preset", "compact");
    await showTab(r, "config");
    expect(textOf(r.render())).toContain("padding 0");
    await r.click(await paddingUp());
    expect(r.sessionState.get(SID, "padding")).toBe("1");
    expect(textOf(r.render())).toContain("padding 1");
    expect(r.logs).toContainEqual(
      `step-state: padding 0→1 (by 1, session=${SID})`,
    );
  });

  test("a pick back to the saved value is no draft", async () => {
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("💾 save 1");
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("☑ wrap");
    expect(textOf(r.render())).not.toContain("💾");
  });

  test("save writes every draft in one edit, reloads, releases the picks, and the cell is gone", async () => {
    await r.click(await wrapUrl());
    await r.click(await paddingUp());
    await r.click(saveUrl()!);
    const globals = durable.parsed().globals as Record<string, unknown>;
    expect(globals.autoWrap).toBe(false);
    expect(globals.padding).toBe(2);
    expect(r.sessionState.get(SID, "autoWrap")).toBeNull();
    expect(r.sessionState.get(SID, "padding")).toBeNull();
    // The very next render reads the reloaded file: the saved values, and
    // nothing left to save — no frame of the old file without the picks.
    const after = textOf(r.render());
    expect(after).toContain("☐ wrap");
    expect(after).toContain("padding 2");
    expect(after).not.toContain("💾");
    // The save's event names what it wrote and where.
    expect(r.logs).toContainEqual(
      `save: autoWrap=false padding=2 → user level, ${durable.configPath}, drawn at every (session=${SID})`,
    );
    // ONE step in the history: the save's file write and its release together.
    const step = durable.history(SID).past.at(-1)!;
    expect(step.filter((c) => c.kind === "layer")).toEqual([
      expect.objectContaining({ role: "user" }),
    ]);
    expect(step.filter((c) => c.kind === "session")).toEqual(
      expect.arrayContaining([
        { kind: "session", key: "autoWrap", before: "false", after: null },
        { kind: "session", key: "padding", before: "2", after: null },
      ]),
    );
  });

  test("a second click on a bar drawn before the save is a recorded no-op", async () => {
    await r.click(await paddingUp());
    const url = saveUrl()!;
    await r.click(url);
    const saved = durable.text();
    const depth = durable.history(SID).past.length;
    await expect(r.click(url)).resolves.toBeUndefined();
    expect(durable.text()).toBe(saved);
    expect(durable.history(SID).past).toHaveLength(depth);
    expect(r.logs).toContainEqual(
      `save: nothing unsaved at the user level, drawn at every (session=${SID})`,
    );
  });

  // The click is taken; what the host refused shows on the session's ⚠.
  test("a refused write keeps every draft and leaves the file as it was", async () => {
    await r.click(await wrapUrl());
    await r.click(await paddingUp());
    const before = durable.text();
    const depth = durable.history(SID).past.length;
    chmodSync(dirname(durable.configPath), 0o500);
    try {
      await r.click(saveUrl()!);
    } finally {
      chmodSync(dirname(durable.configPath), 0o755);
    }
    expect(lastClickError(r.sessionState, SID)?.text).toMatch(
      /^config write failed: (?:EACCES|EPERM)\b.* — no file changes kept$/,
    );
    expect(durable.history(SID).past).toHaveLength(depth);
    expect(durable.text()).toBe(before);
    expect(r.sessionState.get(SID, "autoWrap")).toBe("false");
    expect(r.sessionState.get(SID, "padding")).toBe("2");
    expect(textOf(r.render())).toContain("💾 save 2");
  });

  test("a pick the render ignores is no draft, and a save leaves it be", async () => {
    await r.click(await paddingUp());
    r.sessionState.set(SID, "theme", "no-such-theme");
    expect(textOf(r.render())).toContain("💾 save 1");
    await r.click(saveUrl()!);
    const globals = durable.parsed().globals as Record<string, unknown>;
    expect(globals.padding).toBe(2);
    expect(globals).not.toHaveProperty("palette");
    // It is released all the same: the save settled every pick that is no
    // draft, and the log names the one it let go of as stale.
    expect(r.sessionState.get(SID, "theme")).toBeNull();
    expect(r.logs).toContainEqual(
      expect.stringMatching(/^released: .*theme \(stale\)/),
    );
  });

  test("a save with nothing unsaved still releases a stale pick, and says so", async () => {
    await r.click(await paddingUp());
    const url = saveUrl()!;
    await r.click(url);
    r.sessionState.set(SID, "theme", "no-such-theme");
    const saved = durable.text();
    await r.click(url);
    expect(durable.text()).toBe(saved);
    expect(r.sessionState.get(SID, "theme")).toBeNull();
    expect(r.logs).toContainEqual(
      `save: nothing unsaved at the user level, drawn at every (session=${SID})`,
    );
    expect(r.logs).toContainEqual(
      expect.stringMatching(/^released: .*theme \(stale\)/),
    );
  });

  // [LAW:verifiable-goals] Revert drops every pick the session level holds,
  // whatever put it there, writes no config file and moves no other session,
  // as one step undo takes back.
  const revertUrl = (): string | undefined =>
    linksOf(r.render()).find((l) =>
      effectsOf(l.url).some((e) => e.verb === "revert"),
    )?.url;
  const undoUrl = (): string =>
    linksOf(r.render()).find((l) => l.text === "↶")!.url;

  test("revert is offered while the session level holds a pick, and not otherwise", async () => {
    expect(revertUrl()).toBeUndefined();
    await r.click(await wrapUrl());
    expect(textOf(r.render())).toContain("💾 save 1 ↩ revert");
    // Wrap picked back to what the file gives: nothing to save, but the
    // session still holds the pick, which pins wrap against the file.
    await r.click(await wrapUrl());
    expect(textOf(r.render())).not.toContain("💾");
    expect([...r.sessionState.picked(SID)]).toEqual(["autoWrap"]);
    await r.click(revertUrl()!);
    expect([...r.sessionState.picked(SID)]).toEqual([]);
    expect(revertUrl()).toBeUndefined();
  });

  test("revert drops every pick the session holds, a value another program wrote included, and writes no config file", async () => {
    const before = durable.text();
    const other = sessionIdOf("settings-levels-other");
    r.sessionState.take(other, null, null);
    r.sessionState.set(other, "padding", "5");
    await r.click(await wrapUrl());
    // Another program's write to this session's own file, beside the click's.
    const placed = placementSettingKey({ id: "clock", segment: "clock" }, "n");
    r.sessionState.configured(
      SID,
      `{ globals: { autoWrap: false, padding: 4 }, placements: { clock: { clock: { n: 7 } } } }`,
    );
    await showTab(r, "config");
    expect(textOf(r.render())).toContain("padding 4");
    expect(textOf(r.render())).toContain("💾 save 2");
    r.sessionState.drainConfigs();

    await r.click(revertUrl()!);

    expect([...r.sessionState.picked(SID)]).toEqual([]);
    const after = textOf(r.render());
    expect(after).toContain("☑ wrap");
    expect(after).toContain("padding 1");
    expect(after).not.toContain("💾");
    expect(after).not.toContain("↩ revert");
    // The session's own file is emptied; no saved level's file moves, and
    // the other session keeps what it picked.
    expect(r.sessionState.drainConfigs()).toEqual([
      expect.objectContaining({
        store: "session-config",
        key: SID,
        value: null,
      }),
    ]);
    expect(durable.text()).toBe(before);
    expect(r.sessionState.get(other, "padding")).toBe("5");
    expect(r.logs).toContainEqual(
      `revert: dropped ${["autoWrap", "padding", placed].join(" ")} (session=${SID})`,
    );
  });

  test("one undo brings every dropped setting back", async () => {
    await r.click(await wrapUrl());
    await r.click(await paddingUp());
    const depth = durable.history(SID).past.length;
    await r.click(revertUrl()!);
    expect(durable.history(SID).past).toHaveLength(depth + 1);
    await r.click(undoUrl());
    expect(r.sessionState.get(SID, "autoWrap")).toBe("false");
    expect(r.sessionState.get(SID, "padding")).toBe("2");
    expect(textOf(r.render())).toContain("💾 save 2 ↩ revert");
  });

  test("a revert on a bar drawn before an earlier one landed drops nothing, and says so", async () => {
    await r.click(await paddingUp());
    const url = revertUrl()!;
    await r.click(url);
    const depth = durable.history(SID).past.length;
    await r.click(url);
    expect(durable.history(SID).past).toHaveLength(depth);
    expect(r.logs).toContainEqual(`revert: dropped nothing (session=${SID})`);
  });
});

// ─── 5b. Save under a preset that pins the setting (brandon-menu-ia-zyf) ────
//
// A user preset pinning a display global shadows the file's top-level value,
// so a save written there would change nothing the bar shows: the carousel
// would re-centre on the pin and every further save repeat the same no-op.
// Both ways the preset becomes active are driven — the file names it, or the
// session picks it and the save writes that pick too — and each asserts the
// bar DRAWS the saved style, not only that its label says so: the plain
// joiner's default separator " | " sits between cells, which no capsule row
// carries.
const PINNING_PRESET = `{
  presets: { narrow: { globals: { endcaps: 'capsule' } } },
  root: { h: ['directory', 'model'] },
}`;
const PINNING_PRESET_NAMED = `{
  globals: { preset: 'narrow' },
  presets: { narrow: { globals: { endcaps: 'capsule' } } },
  root: { h: ['directory', 'model'] },
}`;
const PLAIN_SEAM = " | ";

describe("save under a preset that pins the setting", () => {
  let durable: DurableConfig;
  beforeEach(() => {
    durable = durableConfig("cc-candybar-settings-pin-");
  });
  afterEach(() => durable.dispose());

  // Pick `plain` from the style carousel, save, and return the bar after the
  // save released the pick — what the file alone renders.
  const pickPlainAndSave = async (
    r: ReturnType<typeof rig>,
  ): Promise<string> => {
    await showTab(r, "look");
    await r.click(
      writesTo(
        r.config,
        r.render(),
        sharedMenuStateKey("candybar.pickers"),
      ).find((u) =>
        effectsOf(u).some((e) =>
          landsAt(r.config, e, PICKERS_KEY, "candybar.apply.endcaps"),
        ),
      )!,
    );
    const capsule = textOf(r.render());
    expect(capsule).toContain("◀ ✦ endcaps ▶");
    expect(capsule).not.toContain(PLAIN_SEAM);
    const pickPlain = writesTo(r.config, r.render(), "endcaps").find((u) =>
      effectsOf(u).some((e) => landsAt(r.config, e, "endcaps", "plain")),
    );
    await r.click(pickPlain!);
    const save = linksOf(r.render()).find((l) =>
      effectsOf(l.url).some((e) => e.verb === "save"),
    )!.url;
    await r.click(save);
    expect(r.sessionState.get(SID, "endcaps")).toBeNull();
    return textOf(r.render());
  };

  test("the file names the preset: the save lands in its globals and the bar draws it", async () => {
    const r = rig(PINNING_PRESET_NAMED, durable);
    try {
      await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
      const after = await pickPlainAndSave(r);

      const parsed = durable.parsed() as {
        globals: Record<string, unknown>;
        presets: { narrow: { globals: Record<string, unknown> } };
      };
      expect(parsed.presets.narrow.globals.endcaps).toBe("plain");
      expect(parsed.globals).not.toHaveProperty("endcaps");
      expect(after).toContain(PLAIN_SEAM);
      expect(after).not.toContain("💾");
      expect(r.logs).toContainEqual(
        `save: presets.narrow.globals.endcaps=plain → user level, ${durable.configPath}, drawn at every (session=${SID})`,
      );
    } finally {
      r.dispose();
    }
  });

  test("the session picks the preset: the save writes both, the style into the preset", async () => {
    const r = rig(PINNING_PRESET, durable);
    try {
      await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
      await showTab(r, "presets");
      await r.click(
        writesTo(
          r.config,
          r.render(),
          sharedMenuStateKey("candybar.pickers"),
        ).find((u) =>
          effectsOf(u).some((e) =>
            landsAt(r.config, e, PICKERS_KEY, "candybar.apply.preset"),
          ),
        )!,
      );
      await r.click(
        writesTo(r.config, r.render(), "preset").find((u) =>
          effectsOf(u).some((e) => landsAt(r.config, e, "preset", "narrow")),
        )!,
      );
      const after = await pickPlainAndSave(r);

      const parsed = durable.parsed() as {
        globals: Record<string, unknown>;
        presets: { narrow: { globals: Record<string, unknown> } };
      };
      expect(parsed.globals).toEqual({ preset: "narrow" });
      expect(parsed.presets.narrow.globals.endcaps).toBe("plain");
      expect(r.sessionState.get(SID, "preset")).toBeNull();
      expect(after).toContain(PLAIN_SEAM);
      expect(after).not.toContain("💾");
    } finally {
      r.dispose();
    }
  });
});

// ─── 6. Reset (brandon-save-undo-bwi.wt5) ────────────────────────────────────
//
// A user file carrying settings at BOTH layers a save writes — top-level
// globals and a bundled preset's own fragment — beside content the user
// authored that no reset may touch: a segment, the root, and a preset of their
// own whose pin is part of what they wrote.
const CUSTOMIZED = `{
  // the user's own words
  globals: { palette: 'nord', padding: 2, endcaps: 'capsule' },
  segments: { mine: { template: 'mine' } },
  presets: {
    compact: { globals: { padding: 3 } },
    narrow: { globals: { endcaps: 'plain' } },
  },
  root: { h: ['directory', 'mine'] },
}`;

describe("reset returns settings to the bundled default", () => {
  let r: ReturnType<typeof rig>;
  let durable: DurableConfig;

  beforeEach(async () => {
    durable = durableConfig("cc-candybar-settings-reset-");
    r = rig(CUSTOMIZED, durable);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
  });
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  // The ↺ beside one setting: the link whose only reset names `configKey`,
  // in whichever tab holds that setting's control.
  const TAB_OF: Record<string, string> = { padding: "config" };
  const resetOf = async (configKey: string): Promise<string> => {
    await showTab(r, TAB_OF[configKey] ?? "look");
    return linksOf(r.render()).find(
      (l) =>
        l.text === "↺" &&
        effectsOf(l.url).some(
          (e) => e.verb === "reset-config" && e.args[2] === configKey,
        ),
    )!.url;
  };
  const labelled = (text: string): string | undefined =>
    linksOf(r.render()).find((l) => l.text === text)?.url;
  // The confirm's own ✕: it disarms and leaves the menu open — the risen
  // door is a ✕ that disarms too, but it closes the menu.
  const cancelResetAll = (): string =>
    linksOf(r.render()).find((l) => {
      const args = effectsOf(l.url).flatMap((e) => e.args);
      return (
        l.text === "✕" &&
        args.includes("candybar.resetAll.armed") &&
        !args.includes("candybar.menu")
      );
    })!.url;
  const userContent = () => {
    const { segments, root, presets } = durable.parsed() as {
      segments: unknown;
      root: unknown;
      presets: Record<string, unknown>;
    };
    return { segments, root, narrow: presets.narrow };
  };
  const USER_CONTENT = {
    segments: { mine: { template: "mine" } },
    root: { h: ["directory", "mine"] },
    narrow: { globals: { endcaps: "plain" } },
  };

  test("↺ clears the session's pick and the saved value, and the bar shows the default", async () => {
    r.sessionState.set(SID, "theme", "dracula");
    await showThemePicker(r);
    expect(textOf(r.render())).toContain("dracula ▀▀▀");
    await r.click(await resetOf("palette"));
    expect(r.reloads).toEqual([
      {
        text: durable.text(),
        picks: { theme: "dracula", style: null, padding: null },
      },
    ]);
    expect(r.sessionState.get(SID, "theme")).toBeNull();
    expect(durable.parsed().globals).not.toHaveProperty("palette");
    const theme = DEFAULT_DSL_CONFIG.globals.palette as string;
    expect(textOf(r.render())).toContain(`${theme} ▀▀▀`);
    expect(textOf(r.render())).not.toContain("💾");
    expect(userContent()).toEqual(USER_CONTENT);
  });

  test("↺ clears a value saved into a bundled preset's fragment, never a user preset's pin", async () => {
    await r.click(await resetOf("padding"));
    const parsed = durable.parsed() as {
      globals: Record<string, unknown>;
      presets: Record<string, unknown>;
    };
    expect(parsed.globals).not.toHaveProperty("padding");
    // compact's fragment held nothing else, so the file stops naming it and
    // the bundled compact (padding 0) shows through again.
    expect(parsed.presets).not.toHaveProperty("compact");
    expect(userContent()).toEqual(USER_CONTENT);

    await r.click(await resetOf("endcaps"));
    expect(durable.parsed().globals).not.toHaveProperty("endcaps");
    expect(userContent()).toEqual(USER_CONTENT);
    expect(r.logs).toContainEqual(
      `reset-config: endcaps ${Object.keys(DEFAULT_DSL_CONFIG.presets)
        .map((name) => `presets.${name}.globals.endcaps`)
        .join(" ")} session:endcaps ← ${durable.configPath} (session=${SID})`,
    );
  });

  test("reset all takes two clicks in one open menu, and the door disarms it", async () => {
    const before = durable.text();
    await r.click(labelled("⟲")!);
    expect(durable.text()).toBe(before);
    expect(labelled("⟲")).toBeUndefined();
    expect(labelled("⟲ reset all?")).toBeDefined();
    // Close and reopen the menu: the arm does not survive it.
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    expect(labelled("⟲ reset all?")).toBeUndefined();
    expect(labelled("⟲")).toBeDefined();
    expect(durable.text()).toBe(before);
  });

  // Every renderer's speed is drawn in every session, so a reset all resets
  // each of them, the renderers not drawing the session included.
  test("reset all resets every renderer's speed", async () => {
    r.sessionState.set(SID, "renderer", "tmux");
    for (const renderer of RENDERER_NAMES)
      r.sessionState.set(SID, PER_RENDERER.animationSpeed.key(renderer), "10x");
    await r.click(labelled("⟲")!);
    await r.click(labelled("⟲ reset all?")!);
    expect(
      RENDERER_NAMES.map((n) => r.sessionState.get(SID, PER_RENDERER.animationSpeed.key(n))),
    ).toEqual(RENDERER_NAMES.map(() => null));
  });

  test("the armed reset all offers a ✕ that disarms it without resetting", async () => {
    const before = durable.text();
    await r.click(labelled("⟲")!);
    await r.click(cancelResetAll());
    expect(labelled("⟲ reset all?")).toBeUndefined();
    expect(labelled("⟲")).toBeDefined();
    expect(durable.text()).toBe(before);
  });

  test("an armed reset all stays in view when nothing is left to reset, so it never returns already armed", async () => {
    await r.click(labelled("⟲")!);
    await r.click(labelled("⟲ reset all?")!);
    expect(labelled("⟲")).toBeUndefined();

    // A draft brings `⟲` back; arming it, then losing the draft (an undo),
    // leaves nothing to reset — but the armed confirm and its ✕ stay.
    r.sessionState.set(SID, "padding", "5");
    await r.click(labelled("⟲")!);
    r.sessionState.clear(SID, "padding");
    expect(labelled("⟲ reset all?")).toBeDefined();
    await r.click(cancelResetAll());
    expect(labelled("⟲ reset all?")).toBeUndefined();
    expect(labelled("⟲")).toBeUndefined();
  });

  // brandon-menu-ia-q30.4oj: `⟲` shows whenever a reset would change
  // something — here the file's own values, with no draft to save.
  test("⟲ shows on the first line with no drafts while the file holds a resettable value", () => {
    const [line1 = ""] = textOf(r.render()).split("\n");
    expect(line1).toContain("✎ arrange");
    expect(line1).toContain("⟲");
    expect(line1).not.toContain("💾");
  });

  test("reset all clears every setting at every layer as one step, and undo restores the exact bytes", async () => {
    const before = durable.text();
    r.sessionState.set(SID, "padding", "5");
    r.sessionState.set(SID, "style", "dim");
    const depth = durable.history(SID).past.length;
    await r.click(labelled("⟲")!);
    await r.click(labelled("⟲ reset all?")!);

    // Every setting's reset in one click is ONE write and ONE reload, made
    // while the session still held its picks — released only after.
    expect(r.reloads).toEqual([
      {
        text: durable.text(),
        picks: { theme: null, style: "dim", padding: "5" },
      },
    ]);

    const parsed = durable.parsed() as {
      globals?: Record<string, unknown>;
      presets: Record<string, unknown>;
    };
    expect(parsed.globals ?? {}).toEqual({});
    expect(parsed.presets).not.toHaveProperty("compact");
    expect(userContent()).toEqual(USER_CONTENT);
    expect(r.sessionState.get(SID, "padding")).toBeNull();
    expect(r.sessionState.get(SID, "style")).toBeNull();
    // Nothing is left for a reset to change, so `⟲` is gone.
    expect(labelled("⟲")).toBeUndefined();
    await showGear(r);
    expect(textOf(r.render())).toContain("◀ ◐ style ▀▀▀ ▶");
    expect(textOf(r.render())).not.toContain("💾");
    await showTab(r, "config");
    expect(textOf(r.render())).toContain("padding 1");

    // One click, one step — undone by the ↶ on the bar.
    expect(durable.history(SID).past).toHaveLength(depth + 1);
    await r.click(labelled("↶")!);
    expect(durable.text()).toBe(before);
    expect(r.sessionState.get(SID, "padding")).toBe("5");
    expect(r.sessionState.get(SID, "style")).toBe("dim");
  });
});

// [LAW:verifiable-goals] brandon-menu-ia-q30.nk8: the drift marker is the
// reset. A control shows `↺` only while its reset would change something — a
// session draft or a value the config file holds — and a tab holding such a
// control reads `•`. A value the active preset pins is neither.
describe("the drift marker", () => {
  let durable: DurableConfig;
  beforeEach(() => {
    durable = durableConfig("cc-candybar-settings-drift-");
  });
  afterEach(() => durable.dispose());

  // Every setting whose ↺ the bar draws, read tab by tab (a control renders
  // only while its tab is open).
  const marked = async (r: ReturnType<typeof rig>): Promise<string[]> => {
    const keys = new Set<string>();
    for (const tab of ["look", "presets", "config"]) {
      await showTab(r, tab);
      linksOf(r.render())
        .filter((l) => l.text === "↺")
        .flatMap((l) => effectsOf(l.url))
        .filter((e) => e.verb === "reset-config")
        .forEach((e) => keys.add(e.args[2]!));
    }
    return [...keys].sort();
  };
  // The tabs the strip marks, read off what a reader sees.
  const markedTabs = (r: ReturnType<typeof rig>): string[] =>
    ["look", "presets", "session", "config"].filter((tab) =>
      new RegExp(`${tab} •`).test(textOf(r.render())),
    );
  const open = async (source: string): Promise<ReturnType<typeof rig>> => {
    const r = rig(source, durable);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    return r;
  };

  test("nothing picked and nothing in the file: no ↺, no tab marked, no ⟲", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      expect(await marked(r)).toEqual([]);
      expect(markedTabs(r)).toEqual([]);
      expect(textOf(r.render())).not.toContain("⟲");
    } finally {
      r.dispose();
    }
  });

  test("a draft marks its own control and its tab, and nothing else", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      r.sessionState.set(SID, "padding", "5");
      expect(await marked(r)).toEqual(["padding"]);
      expect(markedTabs(r)).toEqual(["config"]);
      expect(textOf(r.render())).toContain("⟲");
      // The open tab keeps its mark beside the open glyph.
      await showTab(r, "config");
      expect(textOf(r.render())).toContain("▾ ⚙ config •");
    } finally {
      r.dispose();
    }
  });

  // The ⚙ gear sits inside 🎨 look: a draft behind it marks the closed gear
  // and the tab that encloses it.
  test("a gear setting's draft marks the closed ⚙ gear and 🎨 look", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      await showTab(r, "look");
      expect(textOf(r.render())).not.toContain("⚙ •");
      r.sessionState.set(SID, "shade", "deepest");
      expect(textOf(r.render())).toContain("⚙ •");
      expect(markedTabs(r)).toEqual(["look"]);
    } finally {
      r.dispose();
    }
  });

  test("a renderer draft marks 🎨 look", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      r.sessionState.set(SID, "renderer", "tmux");
      expect(markedTabs(r)).toEqual(["look"]);
    } finally {
      r.dispose();
    }
  });

  test("a value the file holds is marked with no draft", async () => {
    const r = await open(CUSTOMIZED);
    try {
      // padding is held twice (globals and compact's fragment), endcaps once;
      // narrow's pin is the user's own preset, which a reset leaves alone.
      expect(await marked(r)).toEqual(["endcaps", "padding", "palette"]);
      expect(markedTabs(r)).toEqual(["look", "config"]);
    } finally {
      r.dispose();
    }
  });

  test("a value the active preset pins is not marked: a reset could not move it", async () => {
    // The user's preset pins endcaps; the file's own preset pick is marked,
    // and so is the tab holding the preset.
    const pinned = await open(PINNING_PRESET_NAMED);
    try {
      expect(await marked(pinned)).toEqual(["preset"]);
      expect(markedTabs(pinned)).toEqual(["presets"]);
    } finally {
      pinned.dispose();
    }
  });

  test("a bundled preset's pin is not marked either; picking the preset is", async () => {
    const r = await open(TWO_SEGMENT_ROOT);
    try {
      r.sessionState.set(SID, "preset", "compact");
      await showTab(r, "config");
      expect(textOf(r.render())).toContain("padding 0");
      expect(await marked(r)).toEqual(["preset"]);
      expect(markedTabs(r)).toEqual(["presets"]);
    } finally {
      r.dispose();
    }
  });
});

// [LAW:verifiable-goals] brandon-theme-picker-bgw.etd: choosing a theme is
// trying several, so a pick must leave the picker open with the new pick
// current. Driven the way a user drives it: clicks found in the drawn
// links and dispatched through the real verb handlers, at 80 columns. The theme
// control is the theme picker (brandon-theme-swatch-8v9r): its label opens a
// row of swatches, so "stays open" is a claim about that row after two picks
// from it.
describe("a pick leaves the picker open", () => {
  let r: ReturnType<typeof rig>;
  beforeEach(async () => {
    r = rig(TWO_SEGMENT_ROOT, undefined, 80);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
    await r.click(
      writesTo(
        r.config,
        r.render(),
        sharedMenuStateKey("candybar.pickers"),
      ).find((u) =>
        effectsOf(u).some((e) =>
          landsAt(r.config, e, PICKERS_KEY, "candybar.apply.theme"),
        ),
      )!,
    );
  });
  afterEach(() => r.dispose());

  // A swatch of the open row other than the one in force (`[▀▀▀]`), and the
  // theme it writes.
  const option = (rendered: Frame) => {
    const hit = linksOf(rendered).find(
      (l) =>
        l.text === "▀▀▀" &&
        effectsOf(l.url).some(
          (e) => e.verb === "set-state" && e.args[1] === "theme",
        ),
    )!;
    const write = effectsOf(hit.url).find((e) => e.args[1] === "theme")!;
    return { url: hit.url, theme: write.args[2]! };
  };
  // The open picker names the theme in force beside its swatch.
  const theme = (rendered: Frame) => /(\S+) ▀▀▀/u.exec(textOf(rendered))![1]!;

  test("two picks in a row from the swatches: still open, the control naming the second pick", async () => {
    const pickOne = option(r.render());
    await r.click(pickOne.url);
    const first = r.render();
    expect(theme(first)).toBe(pickOne.theme);
    const pickTwo = option(first);
    await r.click(pickTwo.url);
    const second = r.render();
    expect(theme(second)).toBe(pickTwo.theme);
    // Still open after each pick: the row's swatches are still drawn.
    expect(option(second)).toBeDefined();
  });
});

// A `↺` reset link is the one legitimate durable write on an unchecked bar:
// it forgets a durable default rather than setting one, so it is not the
// control's own apply.
function isReset(url: string): boolean {
  return effectsOf(url).some((e) => e.verb === "reset-config");
}

// [LAW:verifiable-goals] brandon-save-undo-bwi.o6u: save as preset. Every
// click is found in the rendered bar and dispatched through the real verb
// table, and every assertion on the file is on its exact bytes.
const USER_PRESETS = `{
  globals: { palette: 'nord', padding: 2 },
  segments: { mine: { template: 'mine' } },
  presets: {
    narrow: {
      root: { h: [
        'mine', // mine leads
        'directory',
      ] },
    },
  },
  root: { h: ['directory', 'mine'] },
}`;

// USER_PRESETS once the session in `narrow`, wearing dracula and dim, saved
// its bar: narrow's root copied with its comment, and only the two settings
// that differ from the file's own globals.
const SAVED_CUSTOM_1 = `{
  globals: { palette: 'nord', padding: 2 },
  segments: { mine: { template: 'mine' } },
  presets: {
    narrow: {
      root: { h: [
        'mine', // mine leads
        'directory',
      ] },
    },
    "custom-1": {
      root: { h: [
        'mine', // mine leads
        'directory',
      ] },
      globals: {
        palette: "dracula",
        style: "dim",
      },
    },
  },
  root: { h: ['directory', 'mine'] },
}`;

describe("save as preset", () => {
  let r: ReturnType<typeof rig>;
  let durable: DurableConfig;

  const link = (text: string): string | undefined =>
    linksOf(r.render()).find((l) => l.text === text)?.url;
  // `+ preset`, in the 📚 saves & presets tab.
  const savePreset = async (): Promise<string> => {
    await showTab(r, "presets");
    return link("+ preset")!;
  };
  const effective = (bar = r) =>
    resolveEffectiveGlobals(
      bar.config,
      (key) => bar.sessionState.get(SID, key),
      () => false,
    );
  // The door, 📚 saves & presets, then the preset control's ▸: the ring and
  // the rows beneath it.
  const openPresets = async (bar = r) => {
    await bar.click(writesTo(bar.config, bar.render(), "candybar.menu")[0]!);
    await showTab(bar, "presets");
    await bar.click(
      linksOf(bar.render()).find((l) =>
        effectsOf(l.url).some((e) =>
          landsAt(bar.config, e, PICKERS_KEY, "candybar.apply.preset"),
        ),
      )!.url,
    );
  };

  async function start(
    source: string,
    picks: Record<string, string> = {},
  ): Promise<void> {
    durable = durableConfig("cc-candybar-save-preset-");
    r = rig(source, durable);
    for (const [k, v] of Object.entries(picks)) r.sessionState.set(SID, k, v);
    await openPresets();
  }
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  test("keeps the bar as custom-1 — the arrangement and only what differs — and switches to it", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
      padding: "2",
    });
    await r.click(await savePreset());

    expect(durable.text()).toBe(SAVED_CUSTOM_1);
    // Reloaded once, while the session still held its picks.
    expect(r.reloads).toEqual([
      {
        text: SAVED_CUSTOM_1,
        picks: { theme: "dracula", style: "dim", padding: "2" },
      },
    ]);
    // The preset renders what the picks did, so they are released.
    for (const key of ["theme", "style", "padding"]) {
      expect(r.sessionState.get(SID, key)).toBeNull();
    }
    expect(r.sessionState.get(SID, "preset")).toBe("custom-1");
    const e = effective();
    expect([
      e.preset,
      e.theme.kind === "decided" && e.theme.name,
      e.padding,
    ]).toEqual(["custom-1", "dracula", 2]);
    // The one draft left is the switch.
    const out = textOf(r.render());
    expect(out).toContain("💾 save 1");
    expect(r.logs).toContainEqual(
      `save-preset: custom-1 from=narrow palette=dracula style=dim → ${durable.configPath} (session=${SID})`,
    );
  });

  test("switching away and back changes no byte, and the preset still renders what was saved", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    await r.click(await savePreset());
    await r.click(link("default")!);
    expect(effective().preset).toBe("default");
    expect(effective().theme).toMatchObject({ name: "nord" });
    await r.click(link("custom-1")!);
    expect(durable.text()).toBe(SAVED_CUSTOM_1);
    expect(effective().theme).toMatchObject({ name: "dracula" });
    expect(effective().style).toMatchObject({ name: "dim" });
  });

  test.each([
    ["built-in default", undefined],
    ["global palette", "nord"],
    ["global rule", "{{ if .session_id }}nord{{ else }}dracula{{ end }}"],
  ])(
    "a saved preset keeps its %s after the global theme changes",
    async (_, palette) => {
      await start(JSON.stringify({ globals: { palette } }));
      const { theme } = effective();
      const original = theme.kind === "decided" ? theme.name : theme.source;
      await r.click(await savePreset());
      const saved = durable.parsed();
      expect(saved.presets).toMatchObject({
        "custom-1": { globals: { palette: original } },
      });

      const reloaded = rig(
        JSON.stringify({ ...saved, globals: { palette: "dracula" } }),
      );
      try {
        await openPresets(reloaded);
        expect(effective(reloaded).theme).toMatchObject({ name: "dracula" });
        await reloaded.click(
          linksOf(reloaded.render()).find(({ text }) => text === "custom-1")!
            .url,
        );
        expect(effective(reloaded).theme).toEqual(theme);
      } finally {
        reloaded.dispose();
      }
    },
  );

  test("a second save takes the next free name", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    await r.click(await savePreset());
    await r.click(await savePreset());
    const presets = durable.parsed().presets as Record<string, unknown>;
    expect(Object.keys(presets)).toEqual(["narrow", "custom-1", "custom-2"]);
    // Saved from custom-1 with nothing picked: its arrangement and its pins.
    expect(presets["custom-2"]).toEqual(presets["custom-1"]);
    expect(effective().preset).toBe("custom-2");
  });

  test(`${PRESET_DELETE_GLYPH} deletes the preset it names, returning the file byte for byte, and only a user preset offers it`, async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    expect(textOf(r.render())).toContain(
      `${PRESET_DELETE_GLYPH} delete narrow`,
    );
    await r.click(await savePreset());
    await r.click(link(`${PRESET_DELETE_GLYPH} delete custom-1`)!);

    expect(durable.text()).toBe(USER_PRESETS);
    expect(r.sessionState.get(SID, "preset")).toBeNull();
    expect(effective().preset).toBe("default");
    // `default` is bundled: nothing to delete.
    expect(textOf(r.render())).not.toContain(PRESET_DELETE_GLYPH);
    expect(r.logs).toContainEqual(
      `delete-preset: custom-1 ← ${durable.configPath} (session=${SID})`,
    );
  });

  test("save and delete are one undo step each, restoring the exact bytes and picks", async () => {
    await start(USER_PRESETS, {
      preset: "narrow",
      theme: "dracula",
      style: "dim",
    });
    await r.click(await savePreset());
    await r.click(link(`${PRESET_DELETE_GLYPH} delete custom-1`)!);

    await r.click(link("↶")!);
    expect(durable.text()).toBe(SAVED_CUSTOM_1);
    expect(r.sessionState.get(SID, "preset")).toBe("custom-1");

    await r.click(link("↶")!);
    expect(durable.text()).toBe(USER_PRESETS);
    expect(
      ["preset", "theme", "style"].map((k) => r.sessionState.get(SID, k)),
    ).toEqual(["narrow", "dracula", "dim"]);
  });

  test("a bundled preset is never deleted, even one the file pins a setting on", async () => {
    const source = `{
  presets: { compact: { globals: { padding: 3 } } },
}`;
    await start(source, { preset: "compact" });
    expect(textOf(r.render())).not.toContain(PRESET_DELETE_GLYPH);
    // The click a stale or hand-built URL could still carry.
    await expect(
      r.click(`cc-candybar://delete-preset/${SID}/user/compact`),
    ).rejects.toThrow('cannot delete preset "compact": a layer beneath');
    expect(durable.text()).toBe(source);
  });

  test("deleting the preset the file selects removes the selection too, so the file still loads", async () => {
    const source = `{
  globals: { preset: 'mine' },
  presets: { mine: { globals: { padding: 4 } } },
}`;
    await start(source);
    expect(effective().preset).toBe("mine");
    await r.click(link(`${PRESET_DELETE_GLYPH} delete mine`)!);
    expect(durable.parsed()).toEqual({});
    expect(effective().preset).toBe("default");
  });

  // [LAW:single-enforcer] Every write is proved to load before it lands, so a
  // click that would break the file changes nothing — not the file, not the
  // session's picks.
  test("a preset holding a group cannot be copied — group names are config-wide — and nothing changes", async () => {
    const source = `{
  segments: { mine: { template: 'mine' } },
  presets: {
    grouped: { root: { h: [{ kind: 'group', name: 'extra', label: 'x', children: ['mine'] }] } },
  },
}`;
    await start(source, { preset: "grouped", theme: "dracula" });
    await expect(r.click(await savePreset())).rejects.toThrow(
      /would not load after this write[\s\S]*extra/,
    );
    expect(durable.text()).toBe(source);
    expect(["preset", "theme"].map((k) => r.sessionState.get(SID, k))).toEqual([
      "grouped",
      "dracula",
    ]);
  });

  test("a preset an action targets is not deleted out from under it", async () => {
    const source = `{
  actions: { resetMine: { reset: 'presets.mine.root' } },
  presets: { mine: { globals: { padding: 4 } } },
}`;
    await start(source, { preset: "mine" });
    await expect(
      r.click(link(`${PRESET_DELETE_GLYPH} delete mine`)!),
    ).rejects.toThrow(/would not load after this write[\s\S]*resetMine/);
    expect(durable.text()).toBe(source);
    expect(r.sessionState.get(SID, "preset")).toBe("mine");
  });

  // Preset names are distinct as written, so one that differs from the free
  // name only in punctuation does not take it.
  test("the name is free beside one that differs only in punctuation", async () => {
    const source = `{
  presets: { custom_1: {} },
}`;
    await start(source, { preset: "custom_1", theme: "dracula" });
    await r.click(await savePreset());
    expect(Object.keys(durable.parsed().presets as object)).toEqual([
      "custom_1",
      "custom-1",
    ]);
    expect(effective().preset).toBe("custom-1");
  });

  test("the copy keeps the preset's own globals — those no picker spells too — under the picks", async () => {
    const source = `{
  presets: { spaced: { globals: { palette: 'nord', default_separator: ' | ' } } },
}`;
    await start(source, { preset: "spaced", style: "dim" });
    await r.click(await savePreset());
    const presets = durable.parsed().presets as Record<string, unknown>;
    expect(presets["custom-1"]).toEqual({
      globals: { palette: "nord", default_separator: " | ", style: "dim" },
    });
  });
});

describe("the preset action", () => {
  test.each([
    [{ preset: "rename" }, 'preset must be "save" or "delete", got "rename"'],
    [{ preset: "delete" }, "name must be a string"],
    [
      { preset: "save", name: "x" },
      'Unknown key "name" on a preset action. Expected only: preset',
    ],
  ])("%j is refused at load", (action, message) => {
    expect(() =>
      parseAndValidate(
        "<user>",
        JSON.stringify({ actions: { a: action } }),
        ALLOWED,
        DEFAULT_DSL_CONFIG,
      ),
    ).toThrow(message);
  });
});

// [LAW:verifiable-goals] Which layer of the session's chain an action writes
// is the action's `layer`: a role on any config write, `ask` on a save alone,
// and nothing on an action that writes no config.
describe("an action's layer", () => {
  const load = (action: unknown) =>
    parseAndValidate(
      "<user>",
      JSON.stringify({ actions: { a: action } }),
      ALLOWED,
      DEFAULT_DSL_CONFIG,
    ).actions["a"];

  test.each([
    [{ persist: "padding", to: "2", layer: "project" }],
    [{ reset: "palette", layer: "local" }],
    [{ preset: "save", layer: "project" }],
    [{ themeDefault: "save", layer: "local" }],
    [{ save: true, layer: "ask" }],
    [{ save: true, layer: "user" }],
  ])("%j loads as declared", (action) => {
    expect(load(action)).toEqual(action);
  });

  test.each([
    [
      { copy: "x", layer: "user" },
      "a copy action writes no config, so it names no layer",
    ],
    [
      { set: "wrap", to: "true", layer: "user" },
      "a set action writes no config, so it names no layer",
    ],
    [
      { persist: "padding", to: "2", layer: "ask" },
      'layer must be one of user, project, local, got "ask"',
    ],
    [
      { save: true, layer: "repo" },
      'layer must be one of user, project, local, ask, got "repo"',
    ],
  ])("%j is refused at load", (action, message) => {
    expect(() => load(action)).toThrow(message);
  });
});

// [LAW:verifiable-goals] candybar-theme-colours-6fq5.ix8: `⤓ default for
// <theme>` behind the theme's ⚙ saves the look the session draws as the active
// theme's default. Found in the rendered bar and dispatched through the real
// verb table; every assertion on the file is on its exact bytes.
const THEMED = `{
  globals: { palette: 'nord' },
  themeDefaults: {
    nord: { variation: 'duo' },
    dracula: { shade: 'brightest' },
  },
}`;

const THEMED_SAVED = `{
  globals: { palette: 'nord' },
  themeDefaults: {
    nord: {
      style: "dim",
      variation: "duo",
      shade: "deepest",
    },
    dracula: { shade: 'brightest' },
  },
}`;

describe("a theme's default look, set from the bar", () => {
  let r: ReturnType<typeof rig>;
  let durable: DurableConfig;

  const SAVE_LABEL = "⤓ default for nord";
  const link = (text: string): string | undefined =>
    linksOf(r.render()).find((l) => l.text === text)?.url;
  const pick = (picks: Record<string, string>): void => {
    for (const [k, v] of Object.entries(picks)) r.sessionState.set(SID, k, v);
  };
  const look = () => {
    const e = resolveEffectiveGlobals(
      r.config,
      (key) => r.sessionState.get(SID, key),
      () => false,
    );
    return [
      e.shade,
      e.variation,
      e.style.kind === "decided" ? e.style.name : "(rule)",
    ];
  };
  // The door, 🎨 look, then the theme's ⚙ gear, where the cell sits beside the
  // settings it saves.
  async function start(source: string): Promise<void> {
    durable = durableConfig("cc-candybar-theme-default-");
    r = rig(source, durable);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showGear(r);
  }
  afterEach(() => {
    r.dispose();
    durable.dispose();
  });

  test("a pick equal to the theme's default is no draft, and picking a theme drafts only the theme", async () => {
    await start(THEMED);
    pick({ variation: "duo" });
    expect(textOf(r.render())).not.toContain("💾 save");
    // dracula's own default shade comes with it: the theme is the one draft.
    r.sessionState.clear(SID, "variation");
    pick({ theme: "dracula" });
    expect(textOf(r.render())).toContain("💾 save 1");
    pick({ shade: "brightest" });
    expect(textOf(r.render())).toContain("💾 save 1");
    pick({ shade: "deepest" });
    expect(textOf(r.render())).toContain("💾 save 2");
  });

  test("the control shows exactly while the look differs from the theme's default", async () => {
    await start(THEMED);
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ variation: "duo" });
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ shade: "deepest" });
    // The theme's name carries its swatch, as every theme name the bar shows
    // does (brandon-theme-swatch-8v9r).
    expect(textOf(r.render())).toContain(`${SAVE_LABEL} ▀▀▀`);
    // Named after the theme the bar wears.
    pick({ theme: "dracula" });
    expect(textOf(r.render())).toContain("⤓ default for dracula ▀▀▀");
  });

  test("the click writes the look into themeDefaults.<theme>, reloads, then releases the picks", async () => {
    await start(THEMED);
    pick({ shade: "deepest", style: "dim" });
    await r.click(link(SAVE_LABEL)!);

    expect(durable.text()).toBe(THEMED_SAVED);
    // Reloaded once, while the session still held its picks.
    expect(r.reloads).toEqual([
      {
        text: THEMED_SAVED,
        picks: { theme: null, style: "dim", padding: null },
      },
    ]);
    for (const key of ["shade", "variation", "style"]) {
      expect(r.sessionState.get(SID, key)).toBeNull();
    }
    // The theme's default now draws what the picks did, and nothing is left
    // to save or to set as the default.
    expect(look()).toEqual(["deepest", "duo", "dim"]);
    const out = textOf(r.render());
    expect(out).not.toContain("⤓ default");
    expect(out).not.toContain("💾 save");
    expect(r.logs).toContainEqual(
      `save-theme-default: nord style=dim variation=duo shade=deepest → ${durable.configPath} (session=${SID})`,
    );
  });

  test("the click releases a stale pick of a setting the theme default does not hold, and says so", async () => {
    await start(THEMED);
    pick({ shade: "deepest", style: "dim" });
    r.sessionState.set(SID, "padding", "99");
    await r.click(link(SAVE_LABEL)!);
    expect(r.sessionState.get(SID, "padding")).toBeNull();
    expect(r.logs).toContainEqual(
      expect.stringMatching(/^released: .*padding \(stale\)/),
    );
  });

  test("a field the user's own globals declare is not the theme's to save", async () => {
    const source = `{
  globals: { palette: 'nord', shade: 'brighter' },
}`;
    await start(source);
    // globals.shade outranks the theme's default, so it is no difference the
    // theme's default could hold — with or without a pick over it.
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ shade: "deepest" });
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ variation: "duo" });
    await r.click(link(SAVE_LABEL)!);
    // The entry keeps the theme's own shade; the variation is saved.
    expect(durable.parsed().themeDefaults).toEqual({
      nord: { shade: "middle", variation: "duo", style: "none" },
    });
    // The shade pick is still a draft, and still held, so the bar does not
    // move; the variation the file now draws is released.
    expect(r.sessionState.get(SID, "shade")).toBe("deepest");
    expect(r.sessionState.get(SID, "variation")).toBeNull();
    expect(look()).toEqual(["deepest", "duo", "none"]);
    expect(textOf(r.render())).toContain("💾 save 1");
  });

  test("a field the active preset pins does not leak into the theme's default", async () => {
    // The bundled zen preset pins style "dim".
    expect(DEFAULT_DSL_CONFIG.presets.zen!.globals?.style).toBe("dim");
    await start(`{
  globals: { palette: 'nord' },
}`);
    pick({ preset: "zen" });
    expect(look()[2]).toBe("dim");
    expect(textOf(r.render())).not.toContain("⤓ default");
    pick({ shade: "deepest" });
    await r.click(link(SAVE_LABEL)!);
    expect(durable.parsed().themeDefaults).toEqual({
      nord: { shade: "deepest", variation: "accent", style: "none" },
    });
  });

  test("↺ clears the theme's default with the rest, so the bar shows the bundled default", async () => {
    await start(THEMED);
    pick({ shade: "deepest" });
    await r.click(link(SAVE_LABEL)!);
    expect(durable.parsed().themeDefaults).toMatchObject({
      nord: { shade: "deepest" },
    });
    await showGear(r);
    const reset = linksOf(r.render()).find(
      (l) =>
        l.text === "↺" &&
        effectsOf(l.url).some(
          (e) => e.verb === "reset-config" && e.args[2] === "shade",
        ),
    );
    expect(reset).toBeDefined();
    await r.click(reset!.url);
    const saved = durable.parsed().themeDefaults as Record<string, object>;
    expect(saved.nord).not.toHaveProperty("shade");
    // Every other theme's entry loses its shade too; its other fields stay.
    expect(saved.dracula).toBeUndefined();
    expect(look()[0]).toBe("middle");
  });

  test("the click is one undo step, restoring the exact bytes and picks", async () => {
    await start(THEMED);
    pick({ shade: "deepest", style: "dim" });
    await r.click(link(SAVE_LABEL)!);
    await r.click(link("↶")!);
    expect(durable.text()).toBe(THEMED);
    expect(
      ["shade", "variation", "style"].map((k) => r.sessionState.get(SID, k)),
    ).toEqual(["deepest", null, "dim"]);
  });

  test("under a theme chosen by a rule there is no name to save: no control, and the click refuses", async () => {
    const source = `{
  globals: { palette: '{{ if true }}nord{{ end }}' },
}`;
    await start(source);
    pick({ shade: "deepest" });
    expect(textOf(r.render())).not.toContain("⤓ default");
    // The click a stale or hand-built URL could still carry.
    await expect(
      r.click(`cc-candybar://save-theme-default/${SID}/user`),
    ).rejects.toThrow(
      "save-theme-default: the theme is chosen by a rule (globals.palette), so there is no name to save as a theme's default",
    );
    expect(durable.text()).toBe(source);
    expect(r.sessionState.get(SID, "shade")).toBe("deepest");
  });
});

describe("the themeDefault action", () => {
  test.each([
    [{ themeDefault: "load" }, 'themeDefault must be "save"'],
    [
      { themeDefault: "save", theme: "nord" },
      'Unknown key "theme" on a themeDefault action. Expected only: themeDefault',
    ],
  ])("%j is refused at load", (action, message) => {
    expect(() =>
      parseAndValidate(
        "<user>",
        JSON.stringify({ actions: { a: action } }),
        ALLOWED,
        DEFAULT_DSL_CONFIG,
      ),
    ).toThrow(message);
  });
});

// 🎨 look's renderer: one setting, four ways to draw the bar.
describe("the renderer", () => {
  // The settings menu open on 🎨 look with the renderer's list open.
  const openRenderer = async (
    facts: { tmuxPane?: string; displays?: PayloadDisplays } = {},
  ) => {
    const r = rig(TWO_SEGMENT_ROOT);
    r.tmuxPane = facts.tmuxPane ?? "";
    r.displays = facts.displays ?? { ...NO_DISPLAY_ISSUES, attached: false };
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
    const opener = linksOf(r.render()).find((l) =>
      l.text.includes("📺 renderer"),
    );
    if (opener === undefined) throw new Error("no link opens 📺 renderer");
    await r.click(opener.url);
    return { r };
  };

  // The text the frame draws bold: the renderer in force, among the rows.
  const boldText = (frame: Frame): string =>
    frame.rows
      .flatMap(({ runs }) => runs)
      .filter((run) => run.attrs?.includes("bold") === true)
      .map((run) => run.text)
      .join("");
  // A row of the list: the renderer's name, then what it is or what it needs.
  const rowOf = (frame: Frame, renderer: Renderer): string =>
    textOf(frame)
      .split("\n")
      .find((l) => l.includes(`${RENDERERS[renderer].label}  `))!;
  // A renderer's option in the open list: its label, then what it is.
  const linkOf = (frame: Frame, renderer: Renderer) =>
    linksOf(frame).find((l) =>
      l.text.startsWith(`${RENDERERS[renderer].label}  `),
    );
  const EVERYWHERE = {
    tmuxPane: "%1",
    displays: { ...NO_DISPLAY_ISSUES, attached: true },
  } as const;

  test("lists the four renderers in order, each explained, the one in force marked", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      const text = textOf(r.render());
      const rows = RENDERER_NAMES.map((name) => rowOf(r.render(), name));
      expect(rows.map((row) => text.indexOf(row))).toEqual(
        [...rows.map((row) => text.indexOf(row))].sort((a, b) => a - b),
      );
      RENDERER_NAMES.forEach((name, i) =>
        expect(rows[i]).toContain(RENDERERS[name].about),
      );
      const marked = RENDERER_NAMES.filter((name) =>
        boldText(r.render()).includes(RENDERERS[name].label),
      );
      expect(marked).toEqual(["native"]);
    } finally {
      r.dispose();
    }
  });

  test("choosing a renderer is its setting's write, and marks it", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      for (const name of RENDERER_NAMES) {
        await r.click(linkOf(r.render(), name)!.url);
        expect(r.sessionState.get(SID, "renderer")).toBe(name);
        expect(
          RENDERER_NAMES.filter((n) =>
            boldText(r.render()).includes(RENDERERS[n].label),
          ),
        ).toEqual([name]);
      }
    } finally {
      r.dispose();
    }
  });

  test("an unattached Claude pane offers a process-bound restart only on the juiced row", async () => {
    const { r } = await openRenderer({
      tmuxPane: "%1",
      displays: { ...NO_DISPLAY_ISSUES, attached: false, relaunchPid: 314 },
    });
    try {
      const frame = r.render();
      const [effect] = effectsOf(linkOf(frame, "juiced")!.url);
      expect(effect?.verb).toEqual("attach-renderer");
      expect(effect?.args.slice(0, 2)).toEqual([SID, "314"]);
      expect(
        effectsOf(linkOf(frame, "native")!.url).map((e) => e.verb),
      ).not.toContain("attach-renderer");
    } finally {
      r.dispose();
    }
  });

  test("a renderer the session cannot use stays listed, says what it needs, and takes no click", async () => {
    const { r } = await openRenderer();
    try {
      const frame = r.render();
      expect(rowOf(frame, "juiced")).toContain(
        "needs an attached Claude session or an interactive Claude session in tmux",
      );
      expect(rowOf(frame, "tmux")).toContain(
        "needs Claude Code running in a tmux pane",
      );
      expect(rowOf(frame, "web")).toContain(
        "needs Claude Code running in a tmux pane",
      );
      for (const name of ["juiced", "tmux", "web"] as const)
        expect(linkOf(frame, name)).toBeUndefined();
      expect(linkOf(frame, "native")).toBeDefined();
    } finally {
      r.dispose();
    }
  });

  test("the WebKit window says why the window helper cannot place it", async () => {
    const issue = "the window helper needs Accessibility access";
    const { r } = await openRenderer({
      tmuxPane: "%1",
      displays: { attached: false, windowIssue: issue },
    });
    try {
      const frame = r.render();
      expect(rowOf(frame, "web")).toContain(issue);
      expect(linkOf(frame, "web")).toBeUndefined();
      expect(linkOf(frame, "tmux")).toBeDefined();
    } finally {
      r.dispose();
    }
  });

  // A setting's ◀ ▶: the step links of the apply action writing it.
  const stepsWriting = (frame: Frame, setting: string) =>
    linksOf(frame).filter(
      (l) =>
        (l.text === "◀" || l.text === "▶") &&
        effectsOf(l.url).some(
          (e) => e.verb === "ring-state" && e.args[1]!.includes(setting),
        ),
    );
  test("under every renderer each renderer's speed is drawn, and its arrows step that renderer's speed alone", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    // Each renderer's speed one step past the one the config starts it at.
    const started = globalsFor(r.config);
    const stepped = RENDERER_NAMES.map(
      (n) =>
        ANIMATION_SPEED_NAMES[
          ANIMATION_SPEED_NAMES.indexOf(started[PER_RENDERER.animationSpeed.key(n)]) + 1
        ],
    );
    try {
      for (const [i, name] of RENDERER_NAMES.entries()) {
        await r.click(linkOf(r.render(), name)!.url);
        const frame = r.render();
        await r.click(
          stepsWriting(frame, PER_RENDERER.animationSpeed.key(name)).find((l) => l.text === "▶")!
            .url,
        );
        // Each renderer, once in force, stepped its own speed one step: the
        // speeds of the renderers not yet chosen are untouched.
        expect({
          name,
          speeds: RENDERER_NAMES.map((n) =>
            textOf(frame).includes(`◀ ${RENDERERS[n].label} speed ▶`),
          ),
          steps: RENDERER_NAMES.map(
            (n) => stepsWriting(frame, PER_RENDERER.animationSpeed.key(n)).length,
          ),
          picked: RENDERER_NAMES.map((n) =>
            r.sessionState.get(SID, PER_RENDERER.animationSpeed.key(n)),
          ),
        }).toEqual({
          name,
          speeds: RENDERER_NAMES.map(() => true),
          steps: RENDERER_NAMES.map(() => 2),
          picked: stepped.map((speed, j) => (j <= i ? speed : null)),
        });
      }
    } finally {
      r.dispose();
    }
  });

  test("the window fits its menu automatically without a placement picker", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      await r.click(linkOf(r.render(), "web")!.url);
      expect(textOf(r.render())).not.toContain("window placement");
    } finally {
      r.dispose();
    }
  });

  // The renderer carousel's ◀ ▶: the step links of its own apply action.
  const rendererSteps = (frame: Frame) =>
    linksOf(frame).filter(
      (l) =>
        (l.text === "◀" || l.text === "▶") &&
        effectsOf(l.url).some(
          (e) => e.verb === "ring-state" && e.args[1]!.includes("renderer"),
        ),
    );
  test("the renderer's ▶ steps over a renderer the session cannot use", async () => {
    const { r } = await openRenderer({
      tmuxPane: "%1",
      displays: { ...NO_DISPLAY_ISSUES, attached: false },
    });
    try {
      const next = rendererSteps(r.render()).find((l) => l.text === "▶");
      if (next === undefined) throw new Error("the renderer has no ▶");
      await r.click(next.url);
      expect(r.sessionState.get(SID, "renderer")).toBe("tmux");
    } finally {
      r.dispose();
    }
  });
  test("a persist carousel over the renderers steps the file over a renderer the session cannot use", async () => {
    const durable = durableConfig("cc-candybar-renderer-pin-");
    const r = rig(
      `{
        globals: {},
        actions: {
          pinRenderer: { persist: 'renderer', from: 'renderers' },
          pinList: { set: 'pinlist', to: 'open' },
        },
        segments: { pin: { template: '{{ carousel "pinRenderer" "pinList" "pin" }}' } },
        root: { h: ['pin'] },
      }`,
      durable,
    );
    try {
      r.tmuxPane = "%1";
      r.displays = { ...NO_DISPLAY_ISSUES, attached: false };
      const next = linksOf(r.render()).find(
        (l) =>
          l.text === "▶" &&
          effectsOf(l.url).some((e) => e.verb === "ring-config"),
      );
      if (next === undefined) throw new Error("the pin carousel has no ▶");
      await r.click(next.url);
      expect(durable.text()).toMatch(/renderer: ['"]tmux['"]/);
    } finally {
      r.dispose();
      durable.dispose();
    }
  });
  test("with nowhere else to go, the renderer's arrows are drawn and take no click", async () => {
    const { r } = await openRenderer();
    try {
      const frame = r.render();
      expect(textOf(frame)).toContain("◀ 📺 renderer ▶");
      expect(rendererSteps(frame)).toEqual([]);
    } finally {
      r.dispose();
    }
  });

  test("its (?) says what each renderer is and how to start a juiced session", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      for (const line of RENDERER_HELP)
        expect(textOf(r.render())).not.toContain(line);
      const key = "candybar.help.renderer";
      const url = urlsOf(r.render()).find((u) => {
        const effects = effectsOf(u);
        return effects.length === 1 && effects[0]!.args[1] === key;
      });
      if (url === undefined) throw new Error(`no (?) writes ${key}`);
      await r.click(url);
      for (const line of RENDERER_HELP)
        expect(textOf(r.render())).toContain(line);
    } finally {
      r.dispose();
    }
  });

  test("the ⚙ config tab holds no renderer", async () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
      await showTab(r, "config");
      expect(textOf(r.render())).not.toContain("📺 renderer");
      expect(textOf(r.render())).not.toContain("🧪");
    } finally {
      r.dispose();
    }
  });
});

// [LAW:verifiable-goals] candybar-animation-wbxz.a4h: a lane toggle says what
// its frames are doing, so whether a lane works can be seen from the bar.

describe("the renderer's readout", () => {
  const SPINNER = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u;
  // The settings menu open on 🎨 look, the juiced statusline chosen.
  const showToggles = async (): Promise<ReturnType<typeof rig>> => {
    const r = rig(TWO_SEGMENT_ROOT);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
    r.sessionState.set(SID, "renderer", "juiced");
    return r;
  };
  const lineOf = (rendered: Frame): string =>
    textOf(rendered)
      .split("\n")
      .find((l) => l.includes("📺 renderer"))!;
  const following = (feed: Partial<LaneFeeds["statusline"]>): LaneFeeds => ({
    ...UNFOLLOWED_FEEDS,
    statusline: { subscribers: 1, fps: MOVING_FPS, shown: true, ...feed },
  });

  test("under the native statusline, the renderer says nothing more", async () => {
    const r = await showToggles();
    try {
      r.sessionState.set(SID, "renderer", "native");
      const line = lineOf(r.render(following({})));
      expect(line).not.toMatch(/fps|no subscriber/u);
      expect(line).not.toMatch(SPINNER);
    } finally {
      r.dispose();
    }
  });

  test("chosen with nobody following, it says so, and nothing turns", async () => {
    const r = await showToggles();
    try {
      const line = lineOf(r.render());
      expect(line).toContain("no subscriber");
      expect(line).not.toMatch(SPINNER);
    } finally {
      r.dispose();
    }
  });

  test("followed, it counts the frames pushed and its spinner turns every frame", async () => {
    const r = await showToggles();
    try {
      const t0 = 1_792_573_980;
      const glyphs = [0, 1, 2].map(
        (n) =>
          lineOf(
            r.render(
              following({}),
              instantOf(new Date((t0 + n / MOVING_FPS + 0.001) * 1000)),
            ),
          ).match(SPINNER)![0],
      );
      expect(new Set(glyphs).size).toBe(3);
      expect(lineOf(r.render(following({ fps: 29 })))).toMatch(
        new RegExp(`${SPINNER.source} 29 fps`, "u"),
      );
      expect(lineOf(r.render(following({}))).includes("off screen")).toBe(
        false,
      );
    } finally {
      r.dispose();
    }
  });

  test("followed from a pane judged off screen, it says so", async () => {
    const r = await showToggles();
    try {
      expect(lineOf(r.render(following({ fps: 1, shown: false })))).toMatch(
        / 1 fps · off screen/u,
      );
    } finally {
      r.dispose();
    }
  });
});

// [LAW:verifiable-goals] Every bar says how it is redrawn, in its own cell
// right after the door: a bar the feed draws shows the pace the feed draws it
// at (not a count of pushes, which is the lane toggle's); a bar answering
// Claude Code's request shows that it is polled. Every form is one width.
describe("the frame rate beside the door", () => {
  const doorLine = (rendered: Frame): string =>
    textOf(rendered).split("\n")[0]!;
  // The readout is the next text after the door: only padding and chrome
  // between them.
  const afterDoor = (readout: string): RegExp =>
    new RegExp(`${DOOR_GLYPH}[^\\p{L}\\p{N}]*${readout}`, "u");

  test("a frame the feed drew shows the rate the feed draws at, after the door", () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      const line = doorLine(
        r.render(undefined, undefined, { by: "feed", fps: MOVING_FPS }),
      );
      expect(line).toMatch(afterDoor(`${MOVING_FPS} fps`));
    } finally {
      r.dispose();
    }
  });

  test("a request's answer shows that Claude Code polls the bar", () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      const line = doorLine(r.render());
      expect(line).toMatch(afterDoor(POLLED));
      expect(line).not.toMatch(/fps/u);
    } finally {
      r.dispose();
    }
  });

  test("the still pace and polled take the moving pace's width, so nothing after the door moves", () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      const still = doorLine(
        r.render(undefined, undefined, { by: "feed", fps: 1 }),
      );
      const moving = doorLine(
        r.render(undefined, undefined, { by: "feed", fps: MOVING_FPS }),
      );
      const polled = doorLine(r.render());
      // The equal lengths are the padding: an unpadded form would be shorter.
      expect(still).toMatch(afterDoor("1 fps"));
      expect(still.length).toBe(moving.length);
      expect(polled.length).toBe(moving.length);
    } finally {
      r.dispose();
    }
  });
});
