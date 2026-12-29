// [LAW:one-source-of-truth] candybar-settings-ui-aok.1 — THE global settings
// menu: one disclosure that every rendered bar carries, whatever the config
// says — presets, edit mode, and the value controls are reachable from any
// root an author writes, not only from rows they inherited.
//
// [LAW:dataflow-not-control-flow] Placement is a POSITION, never a mode. The
// synthesis runs the same two total functions on every preset root, in the same
// order, every load: `withAnchor` yields a tree that CONTAINS the anchor — the
// author's own placement untouched, or the default position prepended — and
// `expandAnchor` replaces that one leaf with the lowered disclosure subtree
// and the frame-rate cell beside it.
// "The author placed it" and "the author did not" differ only in the VALUE
// handed to one splice; there is no second code path to keep in agreement.
//
// [LAW:one-type-per-behavior] Nothing here is a new render or interaction
// concept. The menu is the disclosure primitive's fourth instance, alongside
// group sugar, `{{ menu }}`, and edit mode's toggle: it calls the SAME
// `disclosureStateVar`/`disclosureCycleAction` functions those
// three call, so a synthesized global menu and a hand-authored group are
// indistinguishable to the render walk.
//
// WHY THIS RUNS FROM validateRenderable, BEFORE synthesizeEditChrome — the two
// passes both rewrite every preset root, so their order is a real decision:
//   • It cannot run at parse time (loader/*.ts) like group/menu synthesis,
//     because the tree it must splice into only exists after merge: a file's
//     rows merge by name over the bundled default's, and it is the MERGED root
//     the menu has to be present in.
//   • It runs BEFORE edit chrome so edit chrome walks the final content tree.
//     Every name minted here lives under the reserved `candybar.` namespace,
//     which `isChromeExempt` excludes, so the menu never acquires a `+`/`-`
//     affordance and can never be edited out of the bar it is the entry point
//     to. Running after would splice the menu into an already-chromed tree,
//     landing it between a segment and the `-` that removes it.
//   • It also GUARANTEES `edit.toggle` and the `edit.mode` state it cycles
//     (see ensureEditToggle below), which edit chrome's gates read and its
//     `✓ done` fires — so the ordering is load-bearing in that direction too,
//     not merely tidy.

import { qualifiedLook } from "./placement-identity.js";
import {
  ABOUT_TRIGGER,
  OUTSIDE_ABOUT,
  aboutMenu,
  STARTUP_PREVIEW,
  SWITCH_PREVIEW,
} from "./about-menu.js";
import { effectiveName, shownVarOf } from "./globals-fields.js";
import { sharedMenuStateKey } from "./menu-keys.js";
import { QUIET_TEXT } from "./quiet-text.js";
import {
  CLICK_MODE_KEY,
  CLICK_MODES,
  DEFAULT_CLICK_MODE,
  HOVER_CLEAR,
  HOVER_KEY,
  HOVER_REGION,
  MODE_GESTURE,
  NO_HOVER,
  SURFACE_VAR,
  type ClickMode,
} from "./click-mode.js";
import type { ActionDecl, DealScope } from "./action.js";
import {
  PLACEMENT_LOOK_SETTINGS,
  walkNodes,
  type ContainerNode,
  type DisclosureRef,
  type DslConfig,
  type LayoutNode,
  type PresetDecl,
  type UnresolvedSegmentDecl,
  type VariableDecl,
  resolveSegments,
} from "./dsl-types.js";
import {
  DISCLOSURE_CLOSED,
  DISCLOSURE_OPEN,
  disclosureCycleAction,
  disclosureNode,
  disclosureStateVar,
  disclosureTerm,
  disclosureTrigger,
  disclosureTriggerCall,
  openDisclosureRef,
  templateLiteral,
} from "./disclosure.js";
import {
  DISCLOSURE_GLYPH_OPEN,
  DOOR_CLOSE_GLYPH,
  DOOR_GLYPH,
} from "./glyph-library.js";
import { LEVEL_KEY, levelMember } from "./view-level.js";
import {
  EDIT_MODE_REF,
  EDIT_TOGGLE_ACTION,
  editModeArtifacts,
} from "./loader/edit-mode.js";
import { presetByName, presetNames, presetRoot } from "./presets.js";
import { quickActions } from "./quick-actions.js";
import { commandTray } from "./command-tray.js";
import { agentTray } from "./agent-tray.js";
import { autocompactControl } from "./autocompact-control.js";
import { formatTokenCount } from "./format-token-count.js";
import { confirmStep } from "./confirm-step.js";
import { EDIT_NS, SETTINGS_NS } from "./reserved-names.js";
import {
  DEFAULT_WRITE_LAYER,
  LAYER_ROLES,
  type LayerRole,
} from "./layer-role.js";
import {
  DIAGNOSTICS_VIEWING,
  SETTINGS_ANCHOR,
  SETTINGS_OPEN,
  SETTINGS_REF,
  FIXED_PLACEMENTS,
  FPS_SEG,
} from "./door.js";
import {
  SETTINGS,
  perSetting,
  type SettingName,
  type SettingProjection,
} from "./setting-projections.js";
import {
  PLACE,
  SUBMENUS,
  SUBMENU_NAMES,
  TABS,
  settingRows,
  MENU_SETTINGS,
  isSubmenu,
  within,
  type Place,
  type PreviewName,
  type SubmenuName,
  type TabName,
} from "./menu-places.js";
import {
  CONTROLLED_FIELDS,
  settingGroup,
  settingNameOf,
  rendererForField,
  rendererUnavailableVar,
  settingControlDomain,
} from "./globals-fields.js";
import {
  controlApply,
  settingControl,
  type Affordance,
} from "./setting-control.js";
import { declareHelp, type HelpArtifacts } from "./help.js";
import {
  drawingVar,
  laneFeedVar,
  LANE_NAMES,
  rendererOf,
  RENDERERS,
  RENDERER_NAMES,
  PAGE_HOST,
  DECLARED_RENDERER_VAR,
  RENDERER_SETTING,
  MOVING_FPS,
  type Drawing,
  type Lane,
} from "./lanes.js";
import { RENDERER_HELP } from "../help-text.js";

// The door lives in src/config/door.ts, downhill of edit mode, which sits
// inside it.
export { SETTINGS_ANCHOR, SETTINGS_OPEN } from "./door.js";

// The body's content segments.
const EDIT_SEG = `${SETTINGS_NS}edit`;
const DEAL_SEG = `${SETTINGS_NS}deal`;
const RESET_LOOK = `${SETTINGS_NS}resetLook`;
const DEAL_CELL = {
  template: `{{ action "${DEAL_SEG}" "🎰 deal" }} {{ action "${RESET_LOOK}" "↺ reset look" }}`,
};
// [LAW:one-source-of-truth] Deal and Reset look share one scope.
export const BUNDLED_DEAL_SCOPE = {
  globals: CONTROLLED_FIELDS.filter(
    (field) => settingGroup(field) === "style",
  ).map(settingNameOf),
  placements: PLACEMENT_LOOK_SETTINGS.map(
    (look) => qualifiedLook(look) ?? look,
  ),
} satisfies DealScope;
export const ARRANGE_DEAL_SEG = `${EDIT_NS}deal`;
const TOOLBAR_SEG = `${SETTINGS_NS}toolbar`;
const TOOLBAR = quickActions(SETTINGS_NS);
const COMMANDS_SEG = `${SETTINGS_NS}commands`;
const COMMANDS = commandTray(`${COMMANDS_SEG}.`);
const AGENTS_SEG = `${SETTINGS_NS}agents`;
const AGENTS = agentTray(`${AGENTS_SEG}.`);
const AUTOCOMPACT_SEG = `${SETTINGS_NS}autocompact`;
const AUTOCOMPACT = autocompactControl(`${AUTOCOMPACT_SEG}.`, formatTokenCount);

// Whether the session's chain can write a layer: the payload's
// `layers.<role>`, read through this input.
const layerVar = (role: LayerRole): string => `${SETTINGS_NS}layers.${role}`;
export const USER_LAYER_WRITABLE = `.${layerVar(DEFAULT_WRITE_LAYER)}`;

// A reference to one of the menu's segments.
const seg = (name: string): LayoutNode => ({ kind: "segment", name });

// ─── The tabs (brandon-menu-tabs-wnu.qqz) ───────────────────────────────────
//
// [LAW:one-type-per-behavior] The door's tabs share one open tab, whose
// body drops below the door's line. Every
// tab is a disclosure trigger on ONE key, which holds the open tab's name, so
// opening one closes the rest and the open one wears its state colour like any
// open trigger. The key starts closed, and closing the door returns it there, as
// it returns everything inside the door (src/config/disclosure-nest.ts), so the
// menu always opens at its top level and a tab's body appears only when clicked.
export const TAB_KEY = `${SETTINGS_NS}tab`;
const tabSeg = (tab: TabName): string => `${TAB_KEY}.${tab}`;
// A tab's own open/close cycle, fired by the tab's click beside the disarms.
export const tabToggle = (tab: TabName): string => `${tabSeg(tab)}.toggle`;
const tabRef = (tab: TabName): DisclosureRef => ({
  variable: TAB_KEY,
  key: TAB_KEY,
  member: tab,
});

// ─── The config menu (candybar-settings-ui-aok.3) ───────────────────────────
//
// [LAW:one-source-of-truth] ONE control per setting, and every control writes
// the session: a pick is a DRAFT until it is saved (brandon-save-undo-bwi.hpi).
// The drafts are derived, never flagged — src/renderer/setting-drafts.ts compares
// the session with what the config file resolves — and `💾 save N` exists
// exactly while there are N of them, writing all of them to one layer of the
// session's chain in one click — the layer the click names, so saving is its
// own, visible act and says where it lands.
const SAVE_SEG = `${SETTINGS_NS}save`;

// ─── Presets the user makes (brandon-save-undo-bwi.o6u) ─────────────────────
const PRESET_SAVE = `${SETTINGS_NS}preset.save`;
const PRESET_SAVE_UNAVAILABLE = `${SETTINGS_NS}preset.saveUnavailable`;
const PRESET_DELETE = `${SETTINGS_NS}preset.delete`;
// A default emoji (Emoji_Presentation), so rich-js measures it the two cells a
// terminal draws: the wastebasket U+1F5D1 is text-default, measured one cell,
// and its VS16 form is honoured unevenly (kgr; test/glyph-width.test.ts).
export const PRESET_DELETE_GLYPH = "🚮";

// [LAW:one-source-of-truth] A control's names, derived from its setting's
// name — the segment that shows it, the action it writes through, and the
// action its ↺ resets — so a control can never name a segment whose action
// writes a different setting.
const controlSeg = (name: string): string => `${SETTINGS_NS}${name}`;
const controlReset = (name: string): string => `${SETTINGS_NS}reset.${name}`;

// ─── A theme's default look (candybar-theme-colours-6fq5.ix8) ──────────────
//
// `⤓ default for <theme>` in the theme's ⚙ gear: save the shade, variation
// and style the bar wears — the gear's own settings — as the active theme's
// default. The cell shows exactly while saving would change something — a fact the daemon publishes every
// render (RenderPayload.themeDefault, src/renderer/setting-drafts.ts), never one
// a template computes — and so is the theme it names: the one the click
// writes.
const THEME_DEFAULT_SEG = `${SETTINGS_NS}themeDefault.save`;
const THEME_DEFAULT_DIFFERS = `${SETTINGS_NS}themeDefault.differs`;
const THEME_DEFAULT_THEME = `${SETTINGS_NS}themeDefault.theme`;
// The theme's name carries its swatch, as every theme name the bar shows does
// (brandon-theme-swatch-8v9r), drawn through the theme control's own action.
const THEME_DEFAULT_CELL: UnresolvedSegmentDecl = {
  when: `{{ and ${USER_LAYER_WRITABLE} .${THEME_DEFAULT_DIFFERS} }}`,
  template:
    `{{ action "${THEME_DEFAULT_SEG}" (printf "⤓ default for %s" .${THEME_DEFAULT_THEME}) }} ` +
    `{{ swatch "${controlApply("theme")}" .${THEME_DEFAULT_THEME} }}`,
};

// ─── Reset all (brandon-save-undo-bwi.wt5) ──────────────────────────────────
//
// [LAW:composability] `⟲ reset all` fires the non-core controls' ↺ in one click —
// a `do` over the resets the controls already declare, so it cannot reset a
// setting differently from that setting's own ↺, and one click is one step in
// the undo history. It takes two clicks: the first arms it (a session key), the
// second fires. The door — the only way into the save cell — disarms it, so
// the confirming click is always made in the view the arming click was made
// in, however that view was later closed.
const RESET_ALL_SEG = `${SETTINGS_NS}resetAll`;
// The door's own open/close cycle, fired beside the disarm.
export const DOOR_TOGGLE = `${SETTINGS_ANCHOR}.toggle`;

// Undo and redo step the session's one settings history
// (src/renderer/settings-history.ts).
const UNDO_ACTION = `${SETTINGS_NS}undo`;
// Revert drops every pick the session level holds.
const REVERT_ACTION = `${SETTINGS_NS}revert`;
// [LAW:one-source-of-truth] `◁` restores what the session's last navigating
// click opened or closed (src/renderer/navigation-history.ts). It leads the
// menu's line, right after the risen door, and is always drawn — quiet
// and inert while there is nothing to go back to — so nothing after it moves.
const BACK_ACTION = `${SETTINGS_NS}back`;
const BACK_STEP = `${BACK_ACTION}.step`;
const BACK_COUNT = `${SETTINGS_NS}navigation.back`;
const BACK_SEG = BACK_ACTION;
const BACK_GLYPH = "◁";
// [LAW:one-source-of-truth] Navigation and editing controls share the theme’s panel
// ground. The bar’s placements keep the decorative colours of their own themes.
export const MENU_CONTROL_STYLE = { bg: "panel", fg: "foreground" } as const;
const BACK_CELL: UnresolvedSegmentDecl = {
  ...MENU_CONTROL_STYLE,
  template:
    `{{ if gt .${BACK_COUNT} 0 }}{{ action "${BACK_ACTION}" "${BACK_GLYPH}" }}` +
    `{{ else }}{{ fg (${QUIET_TEXT}) "${BACK_GLYPH}" }}{{ end }}`,
};
const REDO_ACTION = `${SETTINGS_NS}redo`;

// [LAW:one-source-of-truth] One accordion key for every picker in the menu:
// one key holds one open member, so opening a theme picker closes the style
// picker. The settings menu is a narrow panel — two open drop-downs would
// overflow it — and this is the same shared-key mechanism group sugar uses,
// selected by a value, not a mode. Spelled as a shared `{{ menu }}` key; the
// load refuses an author's `{{ menu }}` the same key (SETTINGS_ACCORDIONS).
const PICKER_KEY = sharedMenuStateKey(`${SETTINGS_NS}pickers`);

// ─── Submenus (brandon-theme-swatch-8v9r, brandon-menus-sjhy.5zy) ─────────
//
// A submenu (SUBMENUS, menu-places.ts) is a member of the accordion the
// control it is laid beside sits on, so opening it closes the lists beside it
// and the reverse — one panel under the row at a time — and the lists of the
// controls inside it share an accordion of their own: a key nested under a
// body holding it would close the body that shows it.
const submenuSeg = (name: SubmenuName): string => `${SETTINGS_NS}${name}`;
const submenuToggle = (name: SubmenuName): string =>
  `${submenuSeg(name)}.toggle`;
// The accordion every list and submenu laid in `place` joins.
export const accordionOf = (place: Place): string =>
  isSubmenu(place)
    ? sharedMenuStateKey(`${SETTINGS_NS}${place}Pickers`)
    : PICKER_KEY;
// [LAW:one-source-of-truth] Every accordion the menu keys, which no author's
// `{{ menu }}` may join (loader/authored-keys.ts): the one each place joins.
export const SETTINGS_ACCORDIONS: ReadonlySet<string> = new Set(
  Object.values(PLACE).map(accordionOf),
);
// A submenu is a member of the accordion the control it is laid beside sits on.
const submenuRef = (name: SubmenuName): DisclosureRef => {
  const key = accordionOf(PLACE[SUBMENUS[name].beside]);
  return { variable: key, key, member: name };
};

// [LAW:types-are-the-program] What each preview a setting's row names draws
// under its list of options — each a row, open while the list is. The list
// names the options; these show what the current one does to the bar.
const PREVIEWS: Readonly<Record<PreviewName, UnresolvedSegmentDecl>> = {
  startup: STARTUP_PREVIEW,
  switch: SWITCH_PREVIEW,
  // `{{ layoutPreview }}` draws every row of the arrangement, one block per
  // segment, named, each block in the tint the bar's variation and shade deal
  // it — so it shows what a preset, a variation or a shade changes.
  layout: { template: "{{ layoutPreview }}" },
  // A style chooses how the bar's palette is adapted, and `{{ themePreview }}`
  // samples exactly the palette the bar is drawn in. (The theme picker carries
  // its own demo of the theme it has selected.)
  palette: { template: "{{ themePreview }}" },
  // While the preset ring is on a preset the user made
  // (brandon-save-undo-bwi.o6u), the click that deletes it; `+ preset` in the
  // 📚 saves & presets tab makes one.
  presetDelete: {
    when: `{{ and ${USER_LAYER_WRITABLE} (not .preset.bundled) }}`,
    template: `{{ action "${PRESET_DELETE}" (printf "${PRESET_DELETE_GLYPH} delete %s" .${SETTINGS.preset.effectiveVar}) }}`,
  },
};

// Row `row` of the body a picker opens: its list's rows, then the rows
// beneath them.
const controlRow = (name: string, row: number): string =>
  `${SETTINGS_NS}list.${name}.${row}`;
// Whether the setting's reset would change anything (RenderPayload.resettable,
// brandon-menu-ia-q30.nk8): the one fact its `↺`, the `•` on every trigger
// opening a place it is under, and `⟲` read.
const controlResettable = (name: string): string =>
  `${SETTINGS_NS}resettable.${name}`;
// What a marked trigger carries after its label.
const DRIFT_MARK = " •";
// [LAW:one-source-of-truth] Why the session cannot act on a control, "" when
// it can: its `unavailable` template, declared as the variable every one of
// its actions names, so its clicks, the `•` and `⟲` read one derived value.
// Its own branch of names: a member's reason sits at
// `unavailable.<setting>.<member>`, and a variable at `unavailable.<setting>`
// would own that subtree.
const controlUnavailable = (name: string): string =>
  `${SETTINGS_NS}unavailable.control.${name}`;
// A template expression, true while the session can act on the control: what
// its reset and the counts that point at it go by. A control that can always
// act holds no gate, since each gate doubles the confirms `⟲` draws from.
const availableWhen = (c: Pick<MenuControl, "name" | "unavailable">): string =>
  c.unavailable === undefined
    ? "true"
    : `(eq .${controlUnavailable(c.name)} "")`;
// A boolean `or` over the controls' resettable flags, each only while its
// control is offered to the session — `false` over none, so a tab holding no
// control is never marked, and a mark never points at a control that cannot
// act there.
const anyResettable = (
  controls: readonly MenuControl[],
  place?: Place,
): string =>
  controls.length === 0
    ? "false"
    : `(or ${controls
        .map((c) => {
          // The options marker describes the open profile. Look and reset-all
          // still account for changes across every profile.
          const visible =
            c.place === place && c.selectedWhen ? c.selectedWhen + " " : "";
          return `(and ${visible}${availableWhen(c)} .${controlResettable(c.name)})`;
        })
        .join(" ")})`;

// The renderer chooses which surface draws a session's frames. The daemon
// reconciles the tmux bar pane and the window from it
// (src/daemon/declared-bar-panes.ts). The attached statusline receives frames
// when Claude Code starts under the attach launcher. The control draws its
// help from the same text as `--help`.

// The `(?)` laid after a control, and the artifacts it declares.
const HELP_ARTIFACTS: HelpArtifacts = {
  variables: {},
  actions: {},
  segments: {},
};
const HELP: Partial<Record<SettingName, LayoutNode>> = {
  [RENDERER_SETTING]: declareHelp(
    `${SETTINGS_NS}help.${RENDERER_SETTING}`,
    RENDERER_HELP,
    [],
    HELP_ARTIFACTS,
  ),
};

// One control of the menu: its setting's row of SETTINGS and what the
// generator made of that setting's declared domain.
interface MenuControl extends SettingProjection {
  readonly name: SettingName;
  readonly selectedWhen: string | undefined;
  readonly control: Affordance;
  readonly beneath: readonly UnresolvedSegmentDecl[];
  // What the menu lays right after it: its help, and the submenus beside it.
  readonly help: readonly LayoutNode[];
  readonly submenus: readonly SubmenuName[];
}

// [LAW:nothing-unseen] While a lane is on, its toggle says what its frames are
// doing: with nobody following the session on that lane, that none is; else a
// spinner turning a glyph every frame the feed draws at its moving rate, then
// the frames that went out to the lane in the last second, and that the pane is judged
// off screen when it is (it is then drawn at one a second). The spinner is the
// motion: it makes every frame new, so the number is the rate the daemon can
// push this lane while something moves, not whether an effect animates. The
// number is what left the daemon; whether those frames arrive is the spinner,
// drawn by the follower: smooth when they do, stepping when a follower falls
// behind (its socket keeps only the newest frame) or the bar is polled. The
// bundled effects move about one visible step a second, so a pushed bar and a
// polled one look alike without it.
const LOCAL_WINDOW = `eq .${drawingVar("surface")} "window"`;
const laneReadout = (lane: Lane): string => {
  const feed = (field: "subscribers" | "fps" | "shown") =>
    `.${laneFeedVar(lane, field)}`;
  const direct =
    lane === "window"
      ? `{{ if ${LOCAL_WINDOW} }}{{ rendererSpinner }} local display{{ else }}`
      : "";
  return (
    direct +
    `{{ if ${feed("subscribers")} }}{{ rendererSpinner }} {{ ${feed("fps")} }} fps` +
    `{{ if not ${feed("shown")} }} · off screen{{ end }}` +
    `{{ else }}no subscriber{{ end }}` +
    (direct ? "{{ end }}" : "")
  );
};
// [LAW:dataflow-not-control-flow] The renderer's readout is its lane's, read
// by the renderer the session draws on: one test, that renderer, picks which
// lane the readout reads, and the native statusline, which has none, reads
// nothing. A session whose agent shows no statusline draws on another
// renderer than its setting names, and its readout follows that one.
const rendererReadout = (): string =>
  LANE_NAMES.map(
    (lane) =>
      `{{ if eq .${DECLARED_RENDERER_VAR} ${JSON.stringify(rendererOf(lane))} }} ${laneReadout(lane)}{{ end }}`,
  ).join("");
// [LAW:nothing-unseen] Every bar says how it is redrawn, in the cell beside the
// door. On a frame the feed drew: the most frames a second the feed draws it
// at — the moving rate while its pane is on a screen, one a second while it
// is not — written `≤`, since the feed draws a bar only as often as it
// changes, and a still bar on a screen is drawn once a second. On a request's
// answer: that Claude Code polls it. A polled bar has no rate to show, since
// its redraws are Claude Code's, and the requests that carry them cannot tell
// its timer from its event redraws or a daemon stall.
// [LAW:dataflow-not-control-flow] The one branch is Drawing's own
// discriminator. Both forms are padded to the wider of `polled` and the
// fastest ceiling, MOVING_FPS, so a bar starting, stopping or losing its lane
// moves no cell after it.
// [LAW:single-enforcer] Every error and warning a draw owes its reader is one
// indicator, a second click region in the door's own cell, so it sits beside
// the door wherever an author put it and no layout can leave it out. It reads
// the draw's `diagnostics` projection, the same list the viewer pages
// (src/render/diagnostics.ts); its click opens the viewer on the first
// message, by that message's key. Nothing to show is an empty label, which draws nothing.
const DIAGNOSTICS_INDICATOR =
  `{{ if .diagnostics.label }} ` +
  `{{ bg .diagnostics.bg (fg .diagnostics.fg (action "${DIAGNOSTICS_VIEWING}" .diagnostics.label .diagnostics.open)) }}` +
  `{{ end }}`;

const OUTSIDE_ARRANGE = `{{ not ${disclosureTerm(EDIT_MODE_REF)} }}`;

// [LAW:one-source-of-truth] The click mode's control (src/config/click-mode.ts):
// a glyph per mode, cycled by a click, and shown only where the surface lacks
// a gesture the mode stands for: a pane with a working mouse delivers both
// hover and alt+click itself, so there is nothing for the toggle to do.
const CLICK_MODE_CYCLE = `${CLICK_MODE_KEY}.cycle`;
const CLICK_MODE_TOGGLE = `${CLICK_MODE_KEY}.toggle`;
const CLICK_MODE_GLYPHS: Readonly<Record<ClickMode, string>> = {
  click: "☝",
  hover: "⌖",
  alt: "⌥",
};
const SURFACE_HAS = (gesture: string): string =>
  `(has ${templateLiteral(gesture)} (splitList " " .${SURFACE_VAR}))`;
// The gestures a mode other than the default stands for, which the plain click
// every surface has cannot stand in for.
const MODE_GESTURES = CLICK_MODES.filter((m) => m !== DEFAULT_CLICK_MODE).map(
  (m) => MODE_GESTURE[m],
);
const CLICK_MODE_WHEN = `{{ and (not (and ${MODE_GESTURES.map(SURFACE_HAS).join(" ")})) (or (not ${disclosureTerm(EDIT_MODE_REF)}) (ne .${CLICK_MODE_KEY} "${DEFAULT_CLICK_MODE}")) }}`;

// [LAW:dataflow-not-control-flow] What keeps a control working in every mode:
// its click under each mode's gesture is its own, declared as data on the
// action, so the draw has no exemption to remember and a mode change cannot
// strand the control that ends it.
const worksInEveryMode = (
  action: string,
): { readonly on: Readonly<Record<string, string>> } => ({
  on: Object.fromEntries(MODE_GESTURES.map((gesture) => [gesture, action])),
});
export const POLLED = "polled";
const AT_MOST = "≤";
const FPS_UNIT = " fps";
const RATE_WIDTH = Math.max(
  POLLED.length,
  AT_MOST.length + String(MOVING_FPS).length + FPS_UNIT.length,
);
const FRAME_RATE =
  `{{ if ${LOCAL_WINDOW} }}${(PAGE_HOST ? "WebKit" : "display").padStart(RATE_WIDTH)}{{ else if eq .${drawingVar("by")} "${"feed" satisfies Drawing["by"]}" }}` +
  `{{ printf "%${RATE_WIDTH - FPS_UNIT.length}s" (printf "${AT_MOST}%d" (int .${drawingVar("fps")})) }}${FPS_UNIT}` +
  `{{ else }}${POLLED.padStart(RATE_WIDTH)}{{ end }}`;

// What a control shows after itself: the renderer its lane's readout.
const TRAIL: Partial<Record<SettingName, string>> = {
  [RENDERER_SETTING]: rendererReadout(),
};

// [LAW:one-source-of-truth] Every setting the menu offers, generated
// (brandon-settings-coverage-g4p.zoj): one control per row of SETTINGS, its
// shape — a toggle, a stepper, a picker — decided by the domain the field's
// row declares beside its spec (`settingControlDomain`), through the same
// generator configure mode uses for a placement's settings. Every apply
// action is a session `set`: a draft until the save cell commits it. A field
// no control shape fits is a `text` row, which is no setting at all.
// The submenus laid right after a setting's control.
const submenusBeside = (name: SettingName): SubmenuName[] =>
  SUBMENU_NAMES.filter((s) => SUBMENUS[s].beside === name);
const menuControl = (name: SettingName): MenuControl => {
  const row: SettingProjection = SETTINGS[name];
  const place = PLACE[name];
  const domain = settingControlDomain(row.configKey);
  const renderer = rendererForField(row.configKey);
  return {
    ...row,
    name,
    place,
    selectedWhen:
      renderer === undefined
        ? undefined
        : `(eq .${SETTINGS[RENDERER_SETTING].effectiveVar} ${JSON.stringify(renderer)})`,
    control: settingControl(
      {
        label: row.label,
        domain,
        ...(row.unavailable === undefined
          ? {}
          : { unavailable: controlUnavailable(name) }),
      },
      row.sessionKey,
      domain.kind === "themes" ? shownVarOf(name) : row.effectiveVar,
      controlApply(name),
      accordionOf(place),
    ),
    beneath: row.previews.map((preview) => PREVIEWS[preview]),
    help: [HELP[name]].filter((h) => h !== undefined),
    submenus: submenusBeside(name),
  };
};
const CONTROL_BY_NAME = perSetting(menuControl);
const CONTROLS = MENU_SETTINGS.map((name) => CONTROL_BY_NAME[name]);
// What a place holds, the controls inside its submenus included.
const controlsUnder = (place: Place): readonly MenuControl[] =>
  CONTROLS.filter((c) => within(c.place, place));
// [LAW:one-source-of-truth] A trigger that opens a place — a tab, a submenu —
// is marked `•` while a control inside it would change on reset
// (brandon-menu-ia-q30.nk8), open or closed, so drift is findable without
// opening each one. The mark rides inside the trigger's link. The door itself
// is unmarked: `⟲` on its line says the same.
const markedDisplay =
  (place: Place) =>
  (text: string): string =>
    `(print ${templateLiteral(text)} (ternary ${templateLiteral(DRIFT_MARK)} "" ${anyResettable(
      controlsUnder(place),
      place,
    )}))`;
// [LAW:single-enforcer] A control, its help and its submenus are drawn
// wherever they are laid: whether each click can act is its action's own
// question (`unavailable`, src/render/action.ts), so a list left open under a
// control that cannot act draws its rows without links.
const nodesForControl = (name: SettingName): LayoutNode[] => {
  const c = CONTROL_BY_NAME[name];
  const children = [
    controlNode(c),
    ...c.help,
    ...c.submenus.map((s) =>
      disclosureNode(submenuSeg(s), submenuRef(s), placeBody(s), "drop"),
    ),
    ...(name === "theme" ? [seg(DEAL_SEG)] : []),
  ];
  return c.selectedWhen === undefined
    ? children
    : [
        {
          kind: "container",
          direction: "horizontal",
          when: `{{ ${c.selectedWhen} }}`,
          children,
        },
      ];
};

// [LAW:one-source-of-truth] Every PLAIN key the settings menu writes — the
// session key every control picks and the config field its save and ↺ write.
// Unlike the `candybar.` names, these are ordinary words a config can own
// (`theme`, `padding`, …), so a reader cannot tell from the key alone whether
// the menu or the author wrote it. This set is the menu's own answer to "which
// keys do I write", derived from the same rows the controls are minted from,
// so a consumer pairing it with an authorship check
// (test/helpers/ambient-chrome.ts) can never drift from what the synthesis
// actually declares.
export const SETTINGS_WRITTEN_KEYS: ReadonlySet<string> = new Set(
  CONTROLS.flatMap((c) => [c.sessionKey, c.configKey]),
);

// [LAW:single-enforcer] `⟲` resets the controls the session it is drawn in
// can act on, by the same check the `•` counts them by: a control that acts
// only in some sessions is reset where it acts, and never by a reset-all
// clicked where it cannot, since the sessions share the setting.
const RESET_CONTROLS = CONTROLS.filter(
  (c) => settingGroup(c.configKey) !== "core",
);
const RESET_ALL = confirmStep(
  RESET_ALL_SEG,
  { arm: "⟲", confirm: "⟲ reset all?" },
  RESET_CONTROLS.map((c) => ({
    action: controlReset(c.name),
    when: availableWhen(c),
  })),
);

// ─── The save cell ──────────────────────────────────────────────────────────
//
// [LAW:one-source-of-truth] `💾 save 3 ↩ revert ↶ ↷ ⟲` — one cell beside
// arrange, each part present exactly while it has something to do, read from
// what the daemon publishes every render: save while there are drafts, revert
// while the session level holds a pick, undo and redo while their stack has
// a step, `⟲` while a non-core control's reset would change
// something (its `↺` shows) or while it is armed, so its confirm is never
// hidden armed. So a click on any part always does something.
interface SavePart {
  readonly body: string;
  readonly shown: string;
}
// The payload paths of the counts the save cell reads; each is read through
// the input variable `saveCountVar(path)`.
const SAVE_COUNTS = [
  "unsaved",
  "picked",
  "history.undo",
  "history.redo",
] as const;
type SaveCount = (typeof SAVE_COUNTS)[number];
const saveCountVar = (count: SaveCount): string => `${SETTINGS_NS}${count}`;
// Exported for edit mode's `✓ save`, which reads the same count.
export const UNSAVED_VAR = saveCountVar("unsaved");
const counted = (count: SaveCount, body: string): SavePart => ({
  body,
  shown: `(gt .${saveCountVar(count)} 0)`,
});
// The save asks which layer (its declaration's `layer: "ask"`), so each link
// binds one. A chain with one writable layer — the user's — draws the save as
// one link, since the bar at that level is the whole bar. A project's chain
// opens the save menu: one level choice per layer it can write, each drawing
// the bar at its level with the picks on top, and a confirm under it that
// writes there. The bar does not change at the confirm, because the save
// compares the picks against that same level.
const SAVE_LABEL = `(printf "💾 save %d" .${UNSAVED_VAR})`;
const writableLayers = (roles: readonly LayerRole[]): string =>
  `(or ${roles.map((role) => `.${layerVar(role)}`).join(" ")})`;
const HAS_WRITABLE_LAYER = writableLayers(LAYER_ROLES);
const HAS_OTHER_LAYER = writableLayers(
  LAYER_ROLES.filter((role) => role !== DEFAULT_WRITE_LAYER),
);

// [LAW:one-type-per-behavior] The save menu is a disclosure like any menu's,
// opened and closed by the one disclosure lowering: hung on the save cell,
// whose body is the level choices.
const SAVE_MENU_KEY = `${SETTINGS_NS}saveMenu`;
const SAVE_MENU_TOGGLE = `${SAVE_MENU_KEY}.toggle`;
const SAVE_MENU_REF = openDisclosureRef(SAVE_MENU_KEY);
// A level choice asks for its level on the level key, as a level group does;
// the save cell's name is its asker, which no group name can spell (the loader
// admits only an identifier as a group name), so no group of the user's opens
// with it.
const saveLevelSeg = (role: LayerRole): string => `${SAVE_SEG}.at.${role}`;
const saveLevelToggle = (role: LayerRole): string =>
  `${saveLevelSeg(role)}.toggle`;
const saveConfirmSeg = (role: LayerRole): string =>
  `${saveLevelSeg(role)}.confirm`;
const saveLevelRef = (role: LayerRole): DisclosureRef => ({
  variable: LEVEL_KEY,
  key: LEVEL_KEY,
  member: levelMember(role, SAVE_SEG),
});
// [LAW:single-enforcer] The save menu offers exactly the layer roles the
// current snapshot can write.
const SAVE_MENU_BODY: ContainerNode = {
  kind: "container",
  direction: "horizontal",
  children: LAYER_ROLES.map((role) =>
    disclosureNode(
      saveLevelSeg(role),
      saveLevelRef(role),
      {
        kind: "container",
        direction: "horizontal",
        children: [seg(saveConfirmSeg(role))],
      },
      "drop",
      `{{ .${layerVar(role)} }}`,
    ),
  ),
};
const SAVE_BODY =
  `{{ if ${HAS_OTHER_LAYER} }}{{ ${disclosureTriggerCall(SAVE_MENU_TOGGLE, SAVE_LABEL, `(print "${DISCLOSURE_GLYPH_OPEN} " ${SAVE_LABEL})`)} }}` +
  `{{ else if ${USER_LAYER_WRITABLE} }}{{ action "${SAVE_SEG}" ${SAVE_LABEL} "${DEFAULT_WRITE_LAYER}" }}{{ end }}`;

const HISTORY_PARTS = [
  counted("history.undo", `{{ action "${UNDO_ACTION}" "↶" }}`),
  counted("history.redo", `{{ action "${REDO_ACTION}" "↷" }}`),
];
export const ARRANGE_BACK_SEG = `${EDIT_NS}back`;
export const ARRANGE_ISSUES_SEG = `${EDIT_NS}issues`;
export const HISTORY_SEG = `${EDIT_NS}history`;
const SAVE_PARTS: readonly SavePart[] = [
  // The save menu's trigger stays while the menu is open, so a level whose
  // bar already holds the picks, or a confirm that leaves nothing unsaved,
  // leaves the menu's toggle in place.
  {
    body: SAVE_BODY,
    shown: `(and ${HAS_WRITABLE_LAYER} (or (gt .${UNSAVED_VAR} 0) ${disclosureTerm(SAVE_MENU_REF)}))`,
  },
  // Revert writes no layer, so it is offered whatever the chain can write.
  counted("picked", `{{ action "${REVERT_ACTION}" "↩ revert" }}`),
  ...HISTORY_PARTS,
  {
    body: RESET_ALL.template,
    shown: `(and ${USER_LAYER_WRITABLE} (or ${anyResettable(RESET_CONTROLS)} ${RESET_ALL.armed}))`,
  },
];
// The parts present, one space between each: `$sep` is empty until the first
// part renders.
// [LAW:dataflow-not-control-flow] The gate is a boolean `or` of booleans: a
// `when` hides only on the literal "false", so an `or` over bare counts would
// render "0" and show an empty cell.
const controlParts = (parts: readonly SavePart[]): UnresolvedSegmentDecl => ({
  ...MENU_CONTROL_STYLE,
  when: `{{ or ${parts.map((p) => p.shown).join(" ")} }}`,
  template:
    `{{ $sep := "" }}` +
    parts
      .map(
        (p) =>
          `{{ if ${p.shown} }}{{ $sep }}${p.body}{{ $sep = " " }}{{ end }}`,
      )
      .join(""),
});
// [LAW:one-source-of-truth] Every two-click step the menu holds, with the view
// it sits in. Every click that can bring a confirm into view disarms it — the
// door every one, a tab click every one that sits in a tab — so a confirm is
// only ever made in the view its arming click was made in, however it left
// view (a body's ✕ only closes), and one that never leaves view (`⟲` on the
// door's line) stays armed across tab clicks.
const CONFIRMS = [
  { step: RESET_ALL, place: "door" },
  { step: COMMANDS, place: "session" },
] as const satisfies ReadonlyArray<{
  readonly step: { readonly disarm: string };
  readonly place: "door" | TabName;
}>;
const disarms = (out: ReadonlyArray<(typeof CONFIRMS)[number]>): string[] =>
  out.map((c) => c.step.disarm);
const DOOR_DISARMS = disarms(CONFIRMS);
const ABOUT = aboutMenu(DOOR_DISARMS);
const TAB_DISARMS = disarms(CONFIRMS.filter((c) => c.place !== "door"));

// [LAW:dataflow-not-control-flow] Every control takes one place in the tree,
// decided by what the generator made of it: an inline control is its own
// cell; a picker hangs its list of options, and the rows beneath it, on the
// control through the one disclosure lowering, dropped below the row it sits
// in. Every picker's list joins one accordion (PICKER_KEY).
function controlNode(c: MenuControl): LayoutNode {
  const self = controlSeg(c.name);
  if (c.control.kind === "inline") return seg(self);
  return disclosureNode(
    self,
    c.control.list.ref,
    {
      kind: "container",
      direction: "vertical",
      children: [...c.control.list.rows, ...c.beneath].map((_, row) =>
        seg(controlRow(c.name, row)),
      ),
    },
    "drop",
  );
}

// [LAW:single-enforcer] The one answer to "is this segment reference the global
// menu's anchor". cross-ref.ts asks it to accept an authored placement of a name
// no config declares (this pass provides it, unconditionally, immediately after
// cross-ref passes), and to reject a SECOND placement — one key holds one open
// state, so two anchors would be two toggles writing one disclosure.
export function isSettingsAnchor(segmentName: string): boolean {
  return segmentName === SETTINGS_ANCHOR;
}

// ─── The anchored-root stamp ────────────────────────────────────────────────

declare const anchored: unique symbol;

// [LAW:parse-dont-validate] A tree that is KNOWN to contain the anchor. The
// stamp is the proof, so `expandAnchor` has no "anchor missing" arm to guard
// and no answer-shaped void to return: the only way to obtain this type is to
// go through `withAnchor`, which establishes the fact by construction.
//
// The theorem includes the anchor inheriting no gate at all — a weaker stamp
// ("contains an anchor" alone) is what let a `when`-gated first row silently
// swallow the menu. The menu is visible under every condition: the default
// placement wraps a gated node rather than entering it, the root's own `when`
// included, and cross-ref rejects an authored placement under a gate
// (`anchorUnderGate`).
type AnchoredRoot = LayoutNode & { readonly [anchored]: true };

// [LAW:dataflow-not-control-flow] The default position, as structural recursion
// over the LayoutNode union rather than a placement mode: descend to the bar's
// FIRST horizontal row and take the LEADING cell there — the bar's first item,
// a fixed corner the eye and the mouse find without reading the row, and the
// one position that does not drift as a config's content grows to its right.
// Total over every tree shape, including the degenerate ones: a bare-segment
// root (the A-grammar collapses a lone top-level ref) grows a horizontal
// wrapper, and an empty container renders the door alone.
//
// [LAW:no-silent-failure] A gated node is wrapped, never entered, so the door
// never inherits the author's gate. A gated row is led from outside its gate,
// on the same line. A gated stack gets the door on its own row above it.
function prependAnchor(node: LayoutNode): LayoutNode {
  const anchorRef: LayoutNode = seg(SETTINGS_ANCHOR);
  if (node.kind === "container" && node.direction === "vertical") {
    const [first, ...rest] = node.children;
    return node.when === undefined && first !== undefined
      ? { ...node, children: [prependAnchor(first), ...rest] }
      : {
          kind: "container",
          direction: "vertical",
          children: [anchorRef, node],
        };
  }
  if (node.kind === "segment") {
    return {
      kind: "container",
      direction: "horizontal",
      children: [anchorRef, node],
    };
  }
  if (node.when === undefined) {
    return { ...node, children: [anchorRef, ...node.children] };
  }
  // [LAW:one-source-of-truth] A gated row is led from outside its gate: it
  // stays the row, now led by the door, and only its gate moves in, onto a
  // container around its cells. A row nested in a row places nothing, so
  // whatever makes it a row (its distribution) stays on the row its cells are
  // laid on, as an ungated row's places the door beside its cells.
  const { when, children, ...row } = node;
  return {
    ...row,
    children: [
      anchorRef,
      { kind: "container", direction: row.direction, when, children },
    ],
  };
}

// [LAW:parse-dont-validate] The checkpoint: in, a tree that may or may not name
// the anchor; out, a tree that provably does. The author's placement passes
// through byte-identical — the position they chose IS the answer — and its
// absence is answered with the default position. One value, two sources.
function withAnchor(node: LayoutNode): AnchoredRoot {
  const placed = countAnchors(node) > 0 ? node : prependAnchor(node);
  return placed as AnchoredRoot;
}

// [LAW:single-enforcer] THE anchor census, read by both consumers of the count:
// `withAnchor` (is there a placement to honor?) and the loader's duplicate check
// (is there more than one?). One traversal definition, so "placed" cannot mean
// different things to the two.
export function countAnchors(node: LayoutNode): number {
  let n = 0;
  for (const each of walkNodes(node)) {
    if (each.kind === "segment" && isSettingsAnchor(each.name)) n += 1;
  }
  return n;
}

// [LAW:single-enforcer] THE gate census for an authored placement: does an
// anchor sit under a `when` or inside a disclosure body? Read by cross-ref,
// which rejects it — the menu is visible under every condition.
export function anchorUnderGate(node: LayoutNode, gated = false): boolean {
  const here = gated || node.when !== undefined;
  if (node.kind === "segment") {
    return (
      (here && isSettingsAnchor(node.name)) ||
      (node.opens !== undefined && anchorUnderGate(node.opens.body, true))
    );
  }
  return node.children.some((child) => anchorUnderGate(child, here));
}

// [LAW:one-source-of-truth] What each place holds (design-docs/SETTINGS-MENU-MAP.md,
// "Structure") — each tab, each submenu — keyed by every place so none can be
// left without a body: its own segments, then the controls `PLACE` puts in
// it, line by line, then what follows them. Every body takes the
// controls, so `PLACE` naming any place is a placement the bar renders. A
// body's own cell whose width changes — one that comes and goes, or relabels
// itself — sits `after` the controls, so it moves none of them; a control's
// own width (its value, its `↺`, a submenu's `•`) moves what follows it.
interface PlaceBody {
  readonly direction: ContainerNode["direction"];
  readonly content: readonly LayoutNode[];
  readonly after: readonly LayoutNode[];
}
const PLACE_BODY: Readonly<Record<Place, PlaceBody>> = {
  // The quick actions, then the commands typed into Claude Code beside the
  // auto-compact window they would summarize at, then the agents a click
  // starts.
  session: {
    direction: "vertical",
    content: [
      seg(TOOLBAR_SEG),
      {
        kind: "container",
        direction: "horizontal",
        children: [seg(COMMANDS_SEG), seg(AUTOCOMPACT_SEG)],
      },
      seg(AGENTS_SEG),
    ],
    after: [],
  },
  rendererOptions: { direction: "horizontal", content: [], after: [] },
  // One row per control `line`, each in declaration order.
  look: { direction: "vertical", content: [], after: [] },
  // The preset, then the cell that saves the bar as a new one.
  presets: { direction: "horizontal", content: [], after: [seg(PRESET_SAVE)] },
  config: { direction: "horizontal", content: [], after: [] },
  // The settings that adapt the theme, then — while the look they make
  // differs from the theme's own default — the cell that saves it as that
  // default.
  gear: {
    direction: "horizontal",
    content: [],
    after: [seg(THEME_DEFAULT_SEG)],
  },
};
// [LAW:dataflow-not-control-flow] A body's direction is how it lays its
// lines: a vertical one stacks each as a row, a horizontal one runs them on.
function placeBody(place: Place): ContainerNode {
  const { direction, content, after } = PLACE_BODY[place];
  const lines = settingRows(place).map((row) => row.flatMap(nodesForControl));
  return {
    kind: "container",
    direction,
    children: [
      ...content,
      ...(direction === "vertical"
        ? lines.map(
            (children): ContainerNode => ({
              kind: "container",
              direction: "horizontal",
              children,
            }),
          )
        : lines.flat()),
      ...after,
    ],
  };
}

// [LAW:one-type-per-behavior] The lowering, THE one every disclosure takes
// (`disclosureNode`, as lowerGroup): the anchor leaf becomes the toggle with
// the menu's body hung on it, wherever it sits, so the author's chosen
// position is the menu's position with nothing else moved. The door opens
// ABOVE: its body's rows stack over the whole bar, which renders as it does
// with the menu closed (brandon-menu-ia-q30.4oj). Each tab is a disclosure
// INSIDE that body — nesting is structure, not a second gate: a tab left open
// yesterday cannot render beside a closed menu today because it hangs on a
// trigger the closed menu does not render. The walk colours the body on the
// door's band and a tab's body on the band the tab opens, one depth
// further (candybar-render-ai7.9).
//
// [LAW:single-enforcer] The anchor is the one position every bar is
// guaranteed, so what every bar carries hangs on it: the door and, beside it,
// how the bar is redrawn and which click mode is active. Each takes its own
// place in the row, even when its display is conditional.
function expandAnchor(
  node: AnchoredRoot | LayoutNode,
  fixed: PresetDecl["fixedPlacements"],
): LayoutNode {
  if (node.kind === "segment") {
    return isSettingsAnchor(node.name)
      ? {
          kind: "container",
          direction: "horizontal",
          // [LAW:one-source-of-truth] Materialize each preset's permanent
          // cells with their settings before the editor and render read them.
          children: FIXED_PLACEMENTS.map((name) => {
            const cell =
              name === SETTINGS_ANCHOR
                ? disclosureNode(name, SETTINGS_REF, DOOR_BODY, "above")
                : seg(name);
            const settings = fixed?.[name];
            return settings ? { ...cell, settings } : cell;
          }),
        }
      : node;
  }
  return {
    ...node,
    children: node.children.map((child) => expandAnchor(child, fixed)),
  };
}

// One line over the bar: `◁ back`, every tab with its body dropped below the
// line, arranging the bar, and the save cell whenever it has something to do.
// The save cell comes and goes, so it sits last and moves nothing. The line
// soft-wraps at the bar's width like any row, and an open tab's body drops
// below the whole line, wrapped or not.
function doorBody(): ContainerNode {
  const controls: ContainerNode = {
    kind: "container",
    direction: "horizontal",
    when: OUTSIDE_ABOUT,
    children: [
      seg(BACK_SEG),
      ...TABS.map(({ member }) =>
        disclosureNode(
          tabSeg(member),
          tabRef(member),
          placeBody(member),
          "drop",
        ),
      ),
      seg(EDIT_SEG),
      disclosureNode(SAVE_SEG, SAVE_MENU_REF, SAVE_MENU_BODY, "drop"),
    ],
  };
  return {
    kind: "container",
    direction: "horizontal",
    children: [controls, ABOUT.body],
  };
}

const DOOR_BODY = doorBody();

// ─── The artifacts ──────────────────────────────────────────────────────────

interface MenuArtifacts {
  readonly variables: Record<string, VariableDecl>;
  readonly actions: Record<string, ActionDecl>;
  readonly segments: Record<string, UnresolvedSegmentDecl>;
}

// [LAW:one-source-of-truth] Everything the menu is, minted ONCE per config and
// merely REFERENCED from each preset root. This is what makes the pass
// idempotent across N presets for free: a preset root carries a segment
// reference, and a second reference to one declaration is a reuse, not the
// self-collision a second `kind: "group"` node would be: group names are one
// synthesis-wide namespace, so a group embedded in two preset roots declares
// itself twice.
function settingsArtifacts(doorGlyph: string): MenuArtifacts {
  const artifacts: MenuArtifacts = {
    variables: {
      ...ABOUT.variables,
      [SETTINGS_ANCHOR]: disclosureStateVar(SETTINGS_ANCHOR, DISCLOSURE_CLOSED),
      [DIAGNOSTICS_VIEWING]: {
        kind: "state",
        key: DIAGNOSTICS_VIEWING,
        default: "0",
      },
      [CLICK_MODE_KEY]: {
        kind: "state",
        key: CLICK_MODE_KEY,
        default: DEFAULT_CLICK_MODE,
      },
    },
    actions: {
      ...ABOUT.actions,
      [DOOR_TOGGLE]: disclosureCycleAction(SETTINGS_ANCHOR, SETTINGS_OPEN),
      [DIAGNOSTICS_VIEWING]: {
        set: DIAGNOSTICS_VIEWING,
        int: true,
        ...worksInEveryMode(DIAGNOSTICS_VIEWING),
      },
      [SETTINGS_ANCHOR]: {
        do: [DOOR_TOGGLE, ...DOOR_DISARMS],
        ...worksInEveryMode(SETTINGS_ANCHOR),
      },
      [CLICK_MODE_CYCLE]: { set: CLICK_MODE_KEY, cycle: [...CLICK_MODES] },
      // A click in hover mode makes its region the hovered one, and stepping
      // the mode puts the hovered region away.
      [HOVER_REGION]: { set: HOVER_KEY, from: "regions" },
      [HOVER_CLEAR]: { set: HOVER_KEY, to: NO_HOVER },
      [CLICK_MODE_TOGGLE]: {
        do: [CLICK_MODE_CYCLE, HOVER_CLEAR],
        ...worksInEveryMode(CLICK_MODE_TOGGLE),
      },
      ...TOOLBAR.actions,
      ...COMMANDS.actions,
      ...AGENTS.actions,
      ...AUTOCOMPACT.actions,
      [DEAL_SEG]: {
        animate: "reel",
        deal: BUNDLED_DEAL_SCOPE,
      },
      [RESET_LOOK]: { revert: "look" },
      [SAVE_SEG]: { save: true, layer: "ask" },
      [REVERT_ACTION]: { revert: true },
      [UNDO_ACTION]: { undo: true },
      // [LAW:composability] Going back can reopen a view a confirm sits in, so
      // it disarms every confirm as the door does: a confirm is only ever
      // clicked in the view its own arming click was made in.
      [BACK_STEP]: { back: true },
      [BACK_ACTION]: { do: [BACK_STEP, ...DOOR_DISARMS] },
      [REDO_ACTION]: { redo: true },
      [PRESET_SAVE]: { preset: "save", unavailable: PRESET_SAVE_UNAVAILABLE },
      [THEME_DEFAULT_SEG]: { themeDefault: "save" },
      [PRESET_DELETE]: {
        preset: "delete",
        name: `{{ .${SETTINGS.preset.effectiveVar} }}`,
      },
    },
    segments: {
      ...ABOUT.segments,
      // [LAW:one-source-of-truth] The door's glyph becomes ✖ when open.
      // Only the close action takes the theme's readable error red.
      [SETTINGS_ANCHOR]: {
        when: OUTSIDE_ARRANGE,
        template:
          `{{ $door := ${disclosureTriggerCall(SETTINGS_ANCHOR, templateLiteral(doorGlyph), templateLiteral(DOOR_CLOSE_GLYPH))} }}` +
          `{{ if ${disclosureTerm(SETTINGS_REF)} }}` +
          `{{ fg (errorRedOn (bgOf)) $door }} ${ABOUT_TRIGGER}` +
          `{{ else }}{{ $door }}{{ end }}` +
          DIAGNOSTICS_INDICATOR,
      },
      [FPS_SEG]: { template: FRAME_RATE, when: OUTSIDE_ARRANGE },
      [CLICK_MODE_KEY]: {
        template: `{{ action "${CLICK_MODE_TOGGLE}" ${CLICK_MODES.map((m) => templateLiteral(CLICK_MODE_GLYPHS[m])).join(" ")} }}`,
        when: CLICK_MODE_WHEN,
      },
      [DEAL_SEG]: DEAL_CELL,
      [ARRANGE_DEAL_SEG]: DEAL_CELL,
      [TOOLBAR_SEG]: { template: TOOLBAR.template },
      [COMMANDS_SEG]: { template: COMMANDS.template },
      [AGENTS_SEG]: { template: AGENTS.template },
      [AUTOCOMPACT_SEG]: {
        // A menu's entries never vanish: where the controls cannot type they
        // are drawn without links, and the cell says why.
        template: AUTOCOMPACT.template(
          (controls, why) => `${controls}{{ with ${why} }} {{ . }}{{ end }}`,
        ),
        bg: AUTOCOMPACT.bg,
        when: AUTOCOMPACT.when,
      },
      [BACK_SEG]: BACK_CELL,
      [ARRANGE_BACK_SEG]: { ...BACK_CELL, when: `{{ gt .${BACK_COUNT} 0 }}` },
      [ARRANGE_ISSUES_SEG]: {
        template: DIAGNOSTICS_INDICATOR,
        when: '{{ ne .diagnostics.label "" }}',
      },
      [SAVE_SEG]: controlParts(SAVE_PARTS),
      [HISTORY_SEG]: controlParts(HISTORY_PARTS),
      [THEME_DEFAULT_SEG]: THEME_DEFAULT_CELL,
      [PRESET_SAVE]: {
        template: `{{ action "${PRESET_SAVE}" "+ preset" }}`,
        when: `{{ ${USER_LAYER_WRITABLE} }}`,
      },
      [EDIT_SEG]: {
        ...MENU_CONTROL_STYLE,
        template: `{{ action "${EDIT_TOGGLE_ACTION}" "✎ arrange" }}`,
      },
    },
  };
  // [LAW:dataflow-not-control-flow] Why the session cannot choose each
  // renderer, "" when it can: the picker lists every renderer and reads each
  // one's reason here (globals-fields.ts `rendererUnavailableVar`).
  for (const name of RENDERER_NAMES)
    artifacts.variables[rendererUnavailableVar(name)] = PAGE_HOST
      ? { kind: "template", template: "" }
      : RENDERERS[name].unavailable;
  artifacts.variables[THEME_DEFAULT_DIFFERS] = {
    kind: "input",
    path: "themeDefault.differs",
    type: "boolean",
    default: false,
  };
  artifacts.variables[THEME_DEFAULT_THEME] = {
    kind: "input",
    path: "themeDefault.theme",
    type: "string",
    default: "",
  };
  artifacts.variables[BACK_COUNT] = {
    kind: "input",
    path: "navigation.back",
    type: "number",
    default: 0,
  };
  // Why a new preset cannot be saved, as the daemon publishes it every render.
  artifacts.variables[PRESET_SAVE_UNAVAILABLE] = {
    kind: "input",
    path: "presetSave",
    default: "",
  };
  // The layers the save offers, as the daemon publishes them every render.
  for (const role of LAYER_ROLES) {
    artifacts.variables[layerVar(role)] = {
      kind: "input",
      path: `layers.${role}`,
      type: "boolean",
      default: false,
    };
  }
  // The counts the daemon publishes every render, read by the save cell.
  for (const count of SAVE_COUNTS) {
    artifacts.variables[saveCountVar(count)] = {
      kind: "input",
      path: count,
      type: "number",
      default: 0,
    };
  }
  // The open tab wears its state colour AND leads with the open-disclosure
  // glyph, so the door's line still says which tab is open at colour depth
  // `none`.
  // [LAW:composability] A tab click is its cycle and the disarm of every
  // confirm a tab holds, as one `do` (the door's shape): the tab is the click's
  // face, and switching tabs drops a half-made confirm it took out of view.
  artifacts.variables[TAB_KEY] = disclosureStateVar(TAB_KEY, DISCLOSURE_CLOSED);
  for (const { member, label } of TABS) {
    artifacts.actions[tabToggle(member)] = disclosureCycleAction(
      TAB_KEY,
      member,
    );
    artifacts.actions[tabSeg(member)] = {
      do: [tabToggle(member), ...TAB_DISARMS],
    };
    const display = markedDisplay(member);
    artifacts.segments[tabSeg(member)] = {
      ...MENU_CONTROL_STYLE,
      template: `{{ ${disclosureTriggerCall(
        tabSeg(member),
        display(label),
        display(`${DISCLOSURE_GLYPH_OPEN} ${label}`),
      )} }}`,
    };
  }
  // The save menu and its level choices: each choice draws the bar at its
  // level while open, and its confirm writes there.
  artifacts.variables[SAVE_MENU_KEY] = disclosureStateVar(
    SAVE_MENU_KEY,
    DISCLOSURE_CLOSED,
  );
  artifacts.actions[SAVE_MENU_TOGGLE] = disclosureCycleAction(
    SAVE_MENU_KEY,
    DISCLOSURE_OPEN,
  );
  artifacts.variables[LEVEL_KEY] = disclosureStateVar(
    LEVEL_KEY,
    DISCLOSURE_CLOSED,
  );
  for (const role of LAYER_ROLES) {
    artifacts.actions[saveLevelToggle(role)] = disclosureCycleAction(
      LEVEL_KEY,
      saveLevelRef(role).member,
    );
    artifacts.segments[saveLevelSeg(role)] = {
      ...MENU_CONTROL_STYLE,
      template: disclosureTrigger(
        saveLevelToggle(role),
        role,
        `${DISCLOSURE_GLYPH_OPEN} ${role}`,
      ),
    };
    artifacts.segments[saveConfirmSeg(role)] = {
      ...MENU_CONTROL_STYLE,
      template: `{{ action "${SAVE_SEG}" "✓ save to ${role}" "${role}" }}`,
    };
  }
  Object.assign(artifacts.variables, COMMANDS.variables, RESET_ALL.variables);
  declareSettingControls(artifacts);
  return artifacts;
}

// Every control's artifacts: the actions the generator minted for it, the ↺
// that returns it to the bundled default — the session's pick and every layer
// of the config file a save can write (resetLayers,
// src/renderer/setting-drafts.ts), keyed by the config field a save writes so
// the two can never name different settings — and its segments. An inline
// control is one cell, the ↺ beside it; a picker is `◀ label ▶`, whose label
// opens its list on the shared accordion key, then the ↺; the rows beneath it
// are segments of their own.
//
// A pick leaves the list open (brandon-theme-picker-bgw.etd): choosing a theme
// is trying several, so each try must not cost a reopen; ✕ closes. That holds for a preset pick too,
// whose click swaps the whole root — the menu survives it because every
// preset root references this one anchor and both open states are session
// keys, not tree positions.
function declareSettingControls(artifacts: MenuArtifacts): void {
  for (const c of CONTROLS) {
    // [LAW:dataflow-not-control-flow] A control that cannot act in some
    // sessions names its reason on every action that writes its setting: its
    // picks (settingControl) and its ↺, so each is drawn without a link
    // there, as any action that cannot act is. Opening its list still shows
    // what it holds.
    const why =
      c.unavailable === undefined
        ? {}
        : { unavailable: controlUnavailable(c.name) };
    if (c.unavailable !== undefined)
      artifacts.variables[controlUnavailable(c.name)] = c.unavailable;
    Object.assign(artifacts.actions, c.control.actions);
    const reset = controlReset(c.name);
    artifacts.actions[reset] = { reset: c.configKey, ...why };
    // The ↺ shows only while its reset would change something — a draft, or
    // a value the file holds at a layer the reset clears (brandon-menu-ia-q30.nk8).
    artifacts.variables[controlResettable(c.name)] = {
      kind: "input",
      path: `resettable.${effectiveName(c.name)}`,
      type: "boolean",
      default: false,
    };
    const resetCell = `{{ if and ${USER_LAYER_WRITABLE} .${controlResettable(c.name)} }} {{ action "${reset}" "↺" }}{{ end }}`;
    Object.assign(artifacts.variables, c.control.variables);
    // Where it cannot act, the control says why once, after its clicks.
    const whyCell =
      c.unavailable === undefined
        ? ""
        : `{{ with .${controlUnavailable(c.name)} }} {{ . }}{{ end }}`;
    artifacts.segments[controlSeg(c.name)] = {
      ...MENU_CONTROL_STYLE,
      template: `${c.control.template}${TRAIL[c.name] ?? ""}${resetCell}${whyCell}`,
    };
    if (c.control.kind === "picker") {
      [
        ...c.control.list.rows.map(
          (template): UnresolvedSegmentDecl => ({ template }),
        ),
        ...c.beneath,
      ].forEach((row, i) => {
        artifacts.segments[controlRow(c.name, i)] = row;
      });
    }
  }
  Object.assign(artifacts.actions, RESET_ALL.actions);
  Object.assign(artifacts.variables, HELP_ARTIFACTS.variables);
  Object.assign(artifacts.actions, HELP_ARTIFACTS.actions);
  Object.assign(artifacts.segments, HELP_ARTIFACTS.segments);
  // Each submenu's trigger: one static label, open or closed — the open
  // trigger wears its band's state colour, as every disclosure trigger does.
  for (const name of SUBMENU_NAMES) {
    const ref = submenuRef(name);
    artifacts.actions[submenuToggle(name)] = disclosureCycleAction(
      ref.key,
      ref.member,
    );
    artifacts.segments[submenuSeg(name)] = {
      ...MENU_CONTROL_STYLE,
      template: `{{ action "${submenuToggle(name)}" ${markedDisplay(name)(SUBMENUS[name].trigger)} }}`,
    };
  }
}

// [LAW:one-source-of-truth] Edit mode's state and switch, ensured rather than
// duplicated: this pass and synthesizeEditModeToggle both mint
// editModeArtifacts(), so whichever lands first is the only one. Ensuring it
// here is not an optional courtesy — the EDIT_SEG segment above fires
// `edit.toggle`, and that pass is demand-driven off a scan of the segments a
// FILE declared, which cannot see a segment this pass mints later.
function ensureEditToggle(artifacts: MenuArtifacts): void {
  const { variables, actions } = editModeArtifacts();
  Object.assign(artifacts.variables, variables);
  Object.assign(artifacts.actions, actions);
}

// [LAW:single-enforcer] THE synthesis entry point, called once from
// validateRenderable after cross-ref/cycle checks pass and before edit chrome.
// Every declared preset — the floor `default` included — gets an explicit
// `presets[name].root` carrying its anchored, expanded tree; `config.root`
// itself is left untouched, exactly as synthesizeEditChrome leaves it, because
// presetRoot falls back to it only for a preset declaring no root of its own
// and every name now declares one.
//
// There is no precondition (brandon-settings-menu-d6f: "The settings menu
// should always be visible no matter what"): what the menu reads is the
// payload's, which every merged config carries and no config can redeclare.
export function synthesizeSettingsMenu(config: DslConfig): DslConfig {
  const artifacts = settingsArtifacts(config.globals.menuGlyph ?? DOOR_GLYPH);
  ensureEditToggle(artifacts);
  const presets: Record<string, PresetDecl> = { ...config.presets };
  for (const name of presetNames(config.presets)) {
    const { node } = presetRoot(config, name);
    const preset = presetByName(config.presets, name);
    const root = expandAnchor(withAnchor(node), preset.fixedPlacements);
    presets[name] = { ...preset, root };
  }
  return {
    ...config,
    variables: { ...config.variables, ...artifacts.variables },
    actions: { ...config.actions, ...artifacts.actions },
    segments: { ...config.segments, ...resolveSegments(artifacts.segments) },
    presets,
  };
}
