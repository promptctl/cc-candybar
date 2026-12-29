// [LAW:one-source-of-truth] The payload inputs: the values the daemon supplies
// to every config — the session a copy or `run` names, the file `↗ config`
// opens, the setting a picker marks current — and that the synthesized chrome
// reads, declared ONCE. The merge gives them the last word over every layer,
// so no config reads another value, and the loader warns of a file's own
// declaration of one.
//
// [LAW:one-way-deps] It lives below the merge and the loader that read it.

import type { VariableDecl } from "./dsl-types.js";
import type { DiagnosticsProjection } from "../render/diagnostics.js";
import {
  drawingVar,
  LANELESS,
  LANE_NAMES,
  laneFeedVar,
  LAUNCH_UNAVAILABLE,
  NEEDS_LAUNCH,
  NEEDS_TMUX,
  RELAUNCH_PID_VAR,
  DECLARED_RENDERER_VAR,
  SLASH_UNAVAILABLE,
  STATUSLINE_SHOWN_VAR,
  UNFOLLOWED,
  type Drawing,
  type LaneFeed,
} from "./lanes.js";
import {
  CONFIG_KEY_TO_EFFECTIVE_VAR,
  SETTING_PROJECTIONS,
} from "./setting-projections.js";
import { EXPRESSION_SLOTS, type ExpressionSlot } from "../themes/policy.js";
import { PLAIN_CLICK } from "../click/gesture.js";
import { SURFACE_VAR } from "./click-mode.js";
import {
  effectiveVarOf,
  FAMILY_NAMES,
  PER_RENDERER,
  perFamily,
  GLOBAL_FIELDS,
  wireKindOf,
  shownVarOf,
  type GlobalField,
} from "./globals-fields.js";

// The input declaration for one published `.effective` value: its row's
// primitive, defaulting to the row's floor ("" for a name, which has none of
// its own until the render settles it).
function effectiveInput(
  field: GlobalField,
  effectiveVar: string,
): VariableDecl {
  const row = GLOBAL_FIELDS[field];
  const kind = wireKindOf(field);
  const floor =
    row.kind === "session" || row.kind === "config" ? row.floor : "";
  return kind === "string"
    ? { kind: "input", path: effectiveVar, default: "" }
    : { kind: "input", path: effectiveVar, type: kind, default: floor };
}

// The frame spelling and the ordinary input it falls back to are the same
// setting's projections. Aliases of a shown path read this table too.
export const SHOWN_INPUTS = new Map(
  SETTING_PROJECTIONS.map((row) => [shownVarOf(row.sessionKey), row]),
);

const EFFECTIVE_INPUTS: Readonly<Record<string, VariableDecl>> =
  Object.fromEntries(
    [...CONFIG_KEY_TO_EFFECTIVE_VAR].map(([field, effectiveVar]) => [
      effectiveVar,
      effectiveInput(field as GlobalField, effectiveVar),
    ]),
  );

// [LAW:types-are-the-program] The input type of every LaneFeed field, so a
// field added to LaneFeed is a compile error here until it is declared.
const LANE_FEED_TYPES = {
  subscribers: "number",
  fps: "number",
  shown: "boolean",
} as const satisfies Record<keyof LaneFeed, "number" | "boolean">;
const LANE_FEED_FIELDS = Object.keys(LANE_FEED_TYPES) as ReadonlyArray<
  keyof LaneFeed
>;

// `term.cols`'s default below: the width a template reads when no render
// injected one.
export const TERM_COLS_FLOOR = 80;

export const PAYLOAD_INPUTS: Readonly<Record<string, VariableDecl>> = {
  project_dir: {
    kind: "input",
    path: "workspace.project_dir",
    default: "",
  },
  "session.id": { kind: "input", path: "session_id", default: "" },
  // Transcript path (a top-level hookData field, spread onto the payload
  // root by composePayload). Read by the quick-action tray's
  // openTranscript action — pass-through, no projection.
  transcript_path: {
    kind: "input",
    path: "transcript_path",
    default: "",
  },
  // The session's resume command and the config file it renders from
  // (RenderPayload.resumeCommand / .configPath), read by the quick-action
  // tray's `⎘ resume` and `↗ config`. "" is "none", which hides the button:
  // an agent cc-candybar cannot start has no resume command, and a bar on
  // the bundled default no config file.
  resume_command: { kind: "input", path: "resumeCommand", default: "" },
  config_path: { kind: "input", path: "configPath", default: "" },
  // The `cc-candybar` of the client that drew this session
  // (RenderPayload.candybarBin), "" for a session whose client reported no
  // hint of itself: a `launch` needs it (LAUNCH_UNAVAILABLE).
  candybar_bin: { kind: "input", path: "candybarBin", default: "" },
  // [LAW:one-source-of-truth] The value every setting and config-only global
  // renders with, whichever rung produced it — the theme, style and effect as
  // the view settles them, every other one as the daemon resolved it. A
  // trigger's label and a picker's current-selection mark read it back, so
  // the label and the bar trace to one resolution. The daemon always provides
  // each; the default is the unreachable-absence floor.
  ...EFFECTIVE_INPUTS,
  // [LAW:single-enforcer] The declaration supplies a type. Only a draw
  // knows which renderer supplies the value.
  ...Object.fromEntries(
    FAMILY_NAMES.map((name) => {
      const path = effectiveVarOf(name);
      const type = wireKindOf(PER_RENDERER[name].typeField);
      return [path, { kind: "input", path, type } satisfies VariableDecl];
    }),
  ),
  ...Object.fromEntries(
    [...SHOWN_INPUTS].map(([path, row]) => [
      path,
      effectiveInput(row.configKey, path),
    ]),
  ),
  // [LAW:one-source-of-truth] brandon-layout-edit-2gc.5 — does the config
  // file author the active preset's root, resolved alongside preset.effective
  // (RenderPayload.preset.customized). edit-chrome.ts's synthesized "↺ …
  // customized" segment gates on this directly; a hand-authored config can
  // read it too for its own reset affordance.
  "preset.customized": {
    kind: "input",
    path: "preset.customized",
    type: "boolean",
    default: false,
  },
  // Does the bundled default declare the active preset (RenderPayload
  // .preset.bundled) — false for a preset the user authored, which the
  // settings menu offers to delete.
  "preset.bundled": {
    kind: "input",
    path: "preset.bundled",
    type: "boolean",
    default: true,
  },
  // Each lane's feed of this session's frames (RenderPayload.feeds), one input
  // per field of LANE_FEED_TYPES.
  ...Object.fromEntries(
    LANE_NAMES.flatMap((lane) =>
      LANE_FEED_FIELDS.map((field) => [
        laneFeedVar(lane, field),
        {
          kind: "input",
          path: laneFeedVar(lane, field),
          type: LANE_FEED_TYPES[field],
          default: UNFOLLOWED[field],
        },
      ]),
    ),
  ),
  // Who this render is drawn for (Drawing): the daemon sets it beside the
  // payload, and a caller rendering without one draws as a request does.
  [drawingVar("by")]: {
    kind: "input",
    path: drawingVar("by"),
    default: "request" satisfies Drawing["by"],
  },
  [drawingVar("surface")]: {
    kind: "input",
    path: drawingVar("surface"),
    default: "",
  },
  [drawingVar("renderer")]: {
    kind: "input",
    path: drawingVar("renderer"),
    default: LANELESS,
  },
  [drawingVar("version")]: {
    kind: "input",
    path: drawingVar("version"),
    default: "",
  },
  [drawingVar("fps")]: {
    kind: "input",
    path: drawingVar("fps"),
    type: "number",
    default: 0,
  },
  // What the drawing surface delivers, and the action the pointer is on
  // (src/render/pointer-facts.ts): the gestures it delivers, space-joined (a
  // link's surface delivers only `left`), and the action's name, "" for none.
  [SURFACE_VAR]: { kind: "input", path: "surface", default: PLAIN_CLICK },
  hover: { kind: "input", path: "hover", default: "" },
  mouseDown: { kind: "input", path: "mouseDown", default: "" },
  // The settings door's indicator (src/render/diagnostics.ts,
  // DiagnosticsProjection): its label, "" while there is nothing to show, the
  // colours of the worst level the draw's diagnostics hold, and the key of
  // the message its click opens.
  ...Object.fromEntries(
    (
      ["label", "fg", "bg", "open"] as const satisfies ReadonlyArray<
        keyof DiagnosticsProjection
      >
    ).map((field) => [
      `diagnostics.${field}`,
      { kind: "input", path: `diagnostics.${field}`, default: "" },
    ]),
  ),

  // [LAW:one-source-of-truth] The usable terminal width for THIS render —
  // the exact post-reserve cell count FlexStrip wraps to. The bound payload
  // carries it, the same width a draw's `opts.width` holds: the value a row
  // fits to (RenderBinding.width) and the strip wraps to, so a template reading
  // it and the wrap algebra can never disagree. Never cached: a resize is just
  // a new value on the same path, re-read every render. The default only
  // applies to compile-only callers that render without a bound width.
  "term.cols": {
    kind: "input",
    path: "term.cols",
    type: "number",
    default: TERM_COLS_FLOOR,
  },

  // The tmux pane this session's Claude Code runs in, as its client's
  // environment names it; "" outside tmux. It is the pane a `slash` click
  // types into.
  "tmux.pane": { kind: "input", path: "tmux.pane", default: "" },
  // Why a slash click cannot type here, derived from the pane above. Declared
  // beside the inputs because every config's slash actions read it, and the
  // merge's last word means no layer can make a slash button look clickable
  // where its verb would refuse it.
  [SLASH_UNAVAILABLE]: {
    kind: "template",
    template: NEEDS_TMUX,
  },
  // Why a launch click cannot open a window here, declared beside the inputs
  // for the same reason.
  [LAUNCH_UNAVAILABLE]: {
    kind: "template",
    template: NEEDS_LAUNCH,
  },

  // What can draw this session's bar: whether the attach launcher follows its
  // statusline, by the session's hints, why its window cannot draw it, ""
  // while it can or none is asked for, and why the host cannot observe the
  // tmux server its lane needs (WorldState.displays).
  "displays.attached": {
    kind: "input",
    path: "displays.attached",
    type: "boolean",
    default: false,
  },
  [RELAUNCH_PID_VAR]: {
    kind: "input",
    path: RELAUNCH_PID_VAR,
    type: "number",
    default: 0,
  },
  "displays.windowIssue": {
    kind: "input",
    path: "displays.windowIssue",
    default: "",
  },
  "displays.tmuxIssue": {
    kind: "input",
    path: "displays.tmuxIssue",
    default: "",
  },
  // Whether the session's agent shows its statusline, and the renderer the
  // session draws on: its setting's, or the one drawing off a statusline its
  // agent does not show (drawableRenderer).
  [STATUSLINE_SHOWN_VAR]: {
    kind: "input",
    path: STATUSLINE_SHOWN_VAR,
    type: "boolean",
    default: true,
  },
  [DECLARED_RENDERER_VAR]: {
    kind: "input",
    path: DECLARED_RENDERER_VAR,
    default: LANELESS,
  },

  // Claude Code's auto-compact window as its `/autocompact` last wrote it
  // (src/segments/autocompact.ts, autoCompactControls): `window` in tokens,
  // 0 under `auto`, -1 (default) ⇒ not read; `applied` is that window capped
  // to the model's context window; `lower`/`higher` are the windows − and +
  // type, 0 where there is none. [LAW:no-silent-failure] `error` is the
  // settings file the daemon could not read, and the only field set when it
  // is.
  "autocompact.window": {
    kind: "input",
    path: "autocompact.window",
    type: "number",
    default: -1,
  },
  ...Object.fromEntries(
    ["applied", "lower", "higher"].map((field) => [
      `autocompact.${field}`,
      {
        kind: "input",
        path: `autocompact.${field}`,
        type: "number",
        default: 0,
      },
    ]),
  ),
  "autocompact.error": {
    kind: "input",
    path: "autocompact.error",
    default: "",
  },

  // Where the session is, as the daemon read it from the checkout on the
  // request, so these answer before the git lane does. `noRepo` is a read that found none.
  "location.main": { kind: "input", path: "location.main", default: "" },
  "location.worktree": {
    kind: "input",
    path: "location.worktree",
    default: "",
  },
  "location.subpath": { kind: "input", path: "location.subpath", default: "" },
  "location.noRepo": {
    kind: "input",
    path: "location.noRepo",
    type: "boolean",
    default: false,
  },

  // The repo's browsable web page, transposed from its remote by the daemon.
  // "" is the genuine "no remote a browser can open" (local-only repo, bare
  // path remote) — the quick-action tray's link reads that value, not a flag.
  "git.repoUrl": { kind: "input", path: "git.repoUrl", default: "" },
};

// [LAW:one-source-of-truth] The payload fields the draw's own instant answers
// (brandon-unfiled-3248.8ro6, step 4): never stored in a view's payload,
// since they move with the instant, but read by each draw — an input at one
// is a projection (projections.ts), so a cache policy over it is refused at
// load, and the view's source answers it from the draw in progress
// (src/dsl/view-source.ts). Each key is a root field; why it moves is how a
// load error says it.
const DRAW_FACTS = {
  today: "the date at the time of rendering",
  feeds: "the frames sent on a lane up to the time of rendering",
  drawing: "the target of the rendering",
  surface: "the gestures delivered by the drawing surface",
  hover: "the action under the pointer",
  mouseDown: "the action currently held by the pointer button",

  diagnostics: "the errors and warnings to display for this rendering",
} as const;
export type DrawFact = keyof typeof DRAW_FACTS;
export const DRAW_PROJECTIONS = {
  ...DRAW_FACTS,
  ...perFamily(() => "the renderer drawing the session decides this setting"),
};
export type DrawProjection = keyof typeof DRAW_PROJECTIONS;

// The draw projection a payload path reads, if any.
export function drawProjectionAt(path: string): DrawProjection | undefined {
  const root = path.split(".", 1)[0]!;
  return Object.hasOwn(DRAW_PROJECTIONS, root)
    ? (root as DrawProjection)
    : undefined;
}

// [LAW:one-source-of-truth] Where each selection slot's `.effective` is read:
// the name the bar wears, which the slot's node answers (a rule's answer, or
// the decided name) — never the payload, so a rule reading the payload closes
// no cycle through it.
export const SLOT_PATHS: Readonly<Record<ExpressionSlot, string>> =
  Object.fromEntries(
    EXPRESSION_SLOTS.map((slot) => [
      slot,
      CONFIG_KEY_TO_EFFECTIVE_VAR.get(slot)!,
    ]),
  ) as Record<ExpressionSlot, string>;

// The selection slot whose `.effective` a payload path reads, if any.
export function slotAt(path: string): ExpressionSlot | undefined {
  const effective = SHOWN_INPUTS.get(path)?.effectiveVar ?? path;
  return EXPRESSION_SLOTS.find((slot) => SLOT_PATHS[slot] === effective);
}
