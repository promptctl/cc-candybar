// The pushed displays. The ordinary statusline also draws on request.

import {
  FEED_ENCODINGS,
  MOVING_FPS,
  type AnimationRenderer,
  type FeedEncoding,
} from "../render/encodings.js";
import { keyedBy } from "./keyed-by.js";
import type { TemplateVarDecl } from "./dsl-types.js";
import {
  DRAWS_BAR_ITSELF,
  type SightingRole,
} from "../daemon/foundations/sighting-roles.js";

// [LAW:one-source-of-truth] The one spelling of "this session runs in a tmux
// pane", as a template expression over the client's tmux hint: the pane a
// slash click types into, and the one a pane renderer splits.
const IN_TMUX = 'ne .tmux.pane ""';

// `handsOff` is whether a lane draws the bar somewhere other than the
// statusline: while it is followed, the statusline hands off to it
// (src/renderer/lane-handoff.ts). The statusline lane draws the statusline
// itself, so it hands off nowhere. `encoding` is what its subscribers are
// pushed (src/render/encodings.ts), and `called` is what prose calls it.
// [LAW:one-source-of-truth] The feed and the protocol derive the pushed
// displays from this table.
export const LANES = {
  statusline: {
    handsOff: false,
    encoding: "ansi",
    called: "the statusline",
  },
  pane: {
    handsOff: true,
    encoding: "hit-mapped",
    called: "the pane",
  },
  // The window lies over the interactive statusline Claude Code keeps
  // drawing in the source pane.
  window: {
    handsOff: false,
    encoding: "frame",
    called: "the window",
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly handsOff: boolean;
      readonly encoding: FeedEncoding;
      readonly called: string;
    }
  >
>;

export const ENGINE_NAMES = ["node", "webkit"] as const;
export type RendererEngine = (typeof ENGINE_NAMES)[number];
export type Lane = keyof typeof LANES;
export type TerminalLane = Exclude<Lane, "window">;
export const { names: LANE_NAMES, record: perLane } = keyedBy(LANES);

// What a renderer needs before a session can choose it, said once each: the
// menu says it of the session it draws for, and `--help` of every session.
const ATTACHED =
  "an attached Claude session or a local Claude session on macOS";
export const RELAUNCH_PID_VAR = "displays.relaunchPid";
const IN_A_TMUX_PANE = "Claude Code running in a tmux pane";
// Why a session outside tmux cannot have a display that lives in its pane, or
// type a slash line into it.
export const NEEDS_TMUX = `{{ if not (${IN_TMUX}) }}needs ${IN_A_TMUX_PANE}{{ end }}`;
// Why a display drawn from the session's tmux pane cannot be: outside tmux,
// that; inside it, `reason`, a template the session's facts fill.
const PANE_DISPLAY = (reason: string) =>
  `${NEEDS_TMUX}{{ if ${IN_TMUX} }}${reason}{{ end }}`;

// [LAW:single-enforcer] The variable saying why a slash click cannot type in
// the session a draw is for, "" when it can (NEEDS_TMUX): the need is the
// verb's, so every slash action, the user's own included, names it
// (`unavailable`, src/render/action.ts), and no button gates itself on tmux.
export const SLASH_UNAVAILABLE = "slash.unavailable";

// [LAW:single-enforcer] The variable saying why a launch click cannot open a
// window for the session a draw is for, "" when it can: the window opens
// beside the session's tmux pane and runs the `cc-candybar` its client names,
// so it needs both, and every `launch` action names it (src/render/action.ts).
export const LAUNCH_UNAVAILABLE = "launch.unavailable";
const NAMES_INSTALL = 'ne .candybar_bin ""';
export const NEEDS_LAUNCH =
  `${NEEDS_TMUX}{{ if not (or (${IN_TMUX}) (${NAMES_INSTALL})) }}; {{ end }}` +
  `{{ if not (${NAMES_INSTALL}) }}needs a cc-candybar client that names its install{{ end }}`;

// The payload's facts of a session's agent and lane: whether the agent shows
// its statusline (showsStatusline, src/agents/types.ts), and the renderer its
// lane is declared for (drawableRenderer), which no subscriber may be drawing.
export const STATUSLINE_SHOWN_VAR = "displays.statusline";
export const DECLARED_RENDERER_VAR = "displays.declaredRenderer";

// [LAW:one-source-of-truth] The ways a session's bar is drawn, in the order
// 🎨 look lists them: the members of the one renderer setting
// (globals.renderer). Each names the pushed lane it draws through (`native`
// is Claude Code polling its statusline, which needs no lane), the long name
// the menu shows, what it is, whether it draws `onStatusline` (in or over the
// agent's own), what it `needs` of any session ("" for nothing), and
// `unavailable`: the variable declaration, a template over the session's
// facts, saying what it needs before it can be chosen, empty when it can. The
// setting's row, the picker's described rows, `--help`, the feed's gate and its
// refusal all read this table. `needs` leaves the statusline out: `--help` and
// `cc-candybar NAME` say it, and that command names its session by a variable
// a feeder-relayed agent never sets (src/agents/muse.ts).
// [LAW:one-type-per-behavior] A renderer is a value of this table, never a
// switch of its own: one setting holds exactly one, so two displays switched
// on at once is unrepresentable.
export const RENDERERS = {
  native: {
    lane: null,
    label: "native statusline",
    about: "Claude Code polls the bar and draws it in its statusline",
    onStatusline: true,
    needs: "",
    unavailable: { kind: "template", template: "" },
  },
  juiced: {
    lane: "statusline",
    label: "juiced statusline",
    about:
      "animates the bar, restarting Claude if needed (unsent drafts are lost)",
    onStatusline: true,
    needs: ATTACHED,
    unavailable: {
      kind: "template",
      template: `{{ if and (not .displays.attached) (not .${RELAUNCH_PID_VAR}) }}needs ${ATTACHED}{{ end }}`,
    },
  },
  tmux: {
    lane: "pane",
    label: "tmux pane",
    about: "animates the bar in a tmux pane split under this session's pane",
    onStatusline: false,
    needs: IN_A_TMUX_PANE,
    // Its pane opens only once a read of the session's server has shown the
    // session's pane, so a server the host cannot observe is a reason.
    unavailable: {
      kind: "template",
      template: PANE_DISPLAY("{{ .displays.tmuxIssue }}"),
    },
  },
  // The window lies over the rows the agent's statusline printed, found by
  // the marks in them (src/render/printed-statusline.ts).
  web: {
    lane: "window",
    label: "WebKit window",
    about:
      "animates the bar over this session's statusline and follows its terminal window",
    onStatusline: true,
    needs: IN_A_TMUX_PANE,
    // Why the host cannot observe the server it follows, or else the window
    // helper's own reason, once it has tried and cannot.
    unavailable: {
      kind: "template",
      template: PANE_DISPLAY(
        "{{ or .displays.tmuxIssue .displays.windowIssue }}",
      ),
    },
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly lane: Lane | null;
      readonly label: string;
      readonly about: string;
      readonly onStatusline: boolean;
      readonly needs: string;
      readonly unavailable: TemplateVarDecl;
    }
  >
>;
export type Renderer = keyof typeof RENDERERS;
export type PerRenderer<T> = Readonly<Record<Renderer, T>>;
export const { names: RENDERER_NAMES, record: perRenderer } =
  keyedBy(RENDERERS);

// [LAW:types-are-the-program] The renderer a session whose agent shows no
// statusline draws on, whatever its setting prefers: the type admits only a
// renderer the table says draws off the statusline.
type OffStatusline = {
  [R in Renderer]: (typeof RENDERERS)[R]["onStatusline"] extends false
    ? R
    : never;
}[Renderer];
export const OFF_STATUSLINE: OffStatusline = "tmux";

// [LAW:single-enforcer] The renderer a session draws on: the one its setting
// prefers, unless that one draws on a statusline its agent does not show.
// The setting keeps the preference, which every other agent's sessions share,
// and the lane declaration and the menu's readout both read this.
export const drawableRenderer = (
  preferred: Renderer,
  statuslineShown: boolean,
): Renderer =>
  statuslineShown || !RENDERERS[preferred].onStatusline
    ? preferred
    : OFF_STATUSLINE;

// [LAW:single-enforcer] Why the session cannot choose its renderer, "" when
// it can: a session whose agent shows no statusline draws on the one renderer
// that draws off it whatever the setting prefers, so a pick there would act
// only on the sessions of other agents, which share the setting.
export const RENDERER_SETTING_UNAVAILABLE: TemplateVarDecl = {
  kind: "template",
  template: `{{ if not .${STATUSLINE_SHOWN_VAR} }}this session's agent shows no statusline, so it draws on the ${RENDERERS[OFF_STATUSLINE].label}{{ end }}`,
};

// [LAW:one-source-of-truth] Claude Code polls the statusline without a
// lane roughly once a second. The feed pushes frames to every other renderer.
export const isPolled = (renderer: Renderer): boolean =>
  RENDERERS[renderer].lane === null;

// [LAW:one-source-of-truth] The feed determines which animations can
// play, even when WebKit executes a terminal draw. Polls have no feed.
export const animationRendererOf = (lane: Lane): AnimationRenderer =>
  FEED_ENCODINGS[LANES[lane].encoding].renderer;

// [LAW:one-source-of-truth] The guide hosts its own displays. The picker,
// defaults and help all use the surfaces the host can actually present.
declare const __CANDYBAR_PAGE__: { readonly transitions: boolean };
export const PAGE_HOST =
  typeof __CANDYBAR_PAGE__ !== "undefined" ? __CANDYBAR_PAGE__ : undefined;
export const HOST_RENDERERS: readonly Renderer[] = PAGE_HOST
  ? ["web", "juiced"]
  : RENDERER_NAMES;
// The picker's order is independent of the preference on a fresh bar.
export const DEFAULT_RENDERER: Renderer = "web";
export function rendererDescription(name: Renderer): string {
  return PAGE_HOST
    ? name === "juiced"
      ? `Stream ANSI directly into the terminal, up to ${MOVING_FPS} fps`
      : "Draw the live bar in this page at display speed"
    : RENDERERS[name].about;
}
// The setting that holds a session's renderer.
export const RENDERER_SETTING = "renderer";

// [LAW:types-are-the-program] The renderer whose frames each lane carries. For
// each lane the type admits only the one renderer the table above draws
// through it, and it requires every lane, so a lane that no renderer, or two,
// draws through fails to compile, as does one handed another lane's renderer.
type DrawsThrough<L extends Lane | null> = {
  [R in Renderer]: (typeof RENDERERS)[R]["lane"] extends L ? R : never;
}[Renderer];
type IsUnion<T, All = T> = T extends unknown
  ? [All] extends [T]
    ? false
    : true
  : never;
type OnlyDrawsThrough<L extends Lane | null> =
  true extends IsUnion<DrawsThrough<L>> ? never : DrawsThrough<L>;
const LANE_RENDERERS: { readonly [L in Lane]: OnlyDrawsThrough<L> } = {
  statusline: "juiced",
  pane: "tmux",
  window: "web",
};
export const rendererOf = <L extends Lane>(
  lane: L,
): (typeof LANE_RENDERERS)[L] => LANE_RENDERERS[lane];
// The renderer that draws through no lane: Claude Code polling its statusline.
export const LANELESS: OnlyDrawsThrough<null> = "native";

// [LAW:no-ambient-temporal-coupling] A reel must hold each step for a
// frame of the display that accepted motion, even at a reduced feed rate.
export interface DrawingCadence {
  readonly renderer: Renderer;
  readonly fps: number;
}
export const POLLING: DrawingCadence = { renderer: LANELESS, fps: 1 };
export const drawingCadence = (
  renderer: Renderer,
  drawing: Drawing,
): DrawingCadence => ({
  renderer,
  fps: drawing.by === "feed" ? drawing.fps : POLLING.fps,
});

// The renderer a session's declared lane is: the one that names it.
export const declaredRenderer = ({ lane }: DeclaredLane): Renderer =>
  lane === null ? LANELESS : rendererOf(lane);

// [LAW:one-source-of-truth] The renderer drawing a session's bar: the one its
// lane is declared for while a subscriber of that lane draws the session, and
// the polled statusline otherwise — a choice alone draws nothing, so a lane
// that has yet to start, or cannot, leaves the bar to the statusline. For an
// agent that shows none, that frame is drawn for its client and discarded.
export const drawingRenderer = (
  { lane }: DeclaredLane,
  following: ReadonlySet<Lane>,
): Renderer =>
  lane !== null && following.has(lane) ? rendererOf(lane) : LANELESS;

export type DeclaredLane =
  | {
      readonly lane: TerminalLane | null;
      readonly engine?: RendererEngine;
    }
  | {
      readonly lane: "window";
      // Prior renderer builds require the placement on the wire. The host derives geometry.
      readonly windowPlacement?: "inset" | "docked";
      readonly engine?: "webkit";
    };

// [LAW:one-source-of-truth] Whether a lane's follower may own the session's
// pointer: only one whose frames say where a pointer can act, since the hover
// it reports is the action it found there.
export const ownsPointer = (lane: Lane): boolean =>
  FEED_ENCODINGS[LANES[lane].encoding].pointer;

export { MOVING_FPS };

// [LAW:nothing-unseen] What one lane of a session's frames is doing, as the
// daemon's feed sees it: how many subscribers of that lane follow the session,
// the frames that went out to that lane in the last second (a
// subscriber's hand-over on joining is not one), and whether the session's pane
// is on a screen — a pane judged off screen is drawn at one frame a second.
// No subscriber is `subscribers: 0`, which pushes nothing.
export interface LaneFeed {
  readonly subscribers: number;
  readonly fps: number;
  readonly shown: boolean;
}
export type LaneFeeds = Readonly<Record<Lane, LaneFeed>>;

// [LAW:types-are-the-program] Who a render is drawn for: a client's render
// request, answered to that client alone — Claude Code's statusline or a
// `frames` display — or the frame feed, whose frames are pushed to every
// lane's subscribers — with that feed's ceiling, the most frames a second it
// draws the bar at, which only a fed bar has. Set beside the payload as
// `drawing`, read through `drawing.by` and `drawing.fps`.
export type Drawing =
  | { readonly by: "request"; readonly client: SightingRole }
  | { readonly by: "feed"; readonly fps: number; readonly surface?: "window" };

// [LAW:single-enforcer] Only the visible owner can advance an animation.
// A terminal feed can keep running underneath the local window.
export function visibleAnimationRenderer(
  display: Renderer,
  drawing: Drawing,
  feeds: LaneFeeds,
): AnimationRenderer | undefined {
  const { lane } = RENDERERS[display];
  if (lane === null || drawing.by === "request") return;
  const renderer = animationRendererOf(lane);
  if (renderer === "webkit")
    return drawing.surface === "window" ? renderer : undefined;
  return drawing.surface !== "window" && feeds[lane].shown
    ? renderer
    : undefined;
}

// [LAW:one-source-of-truth] Whether a render runs the session's effects: only
// where the bar moves. While a lane draws the session, the lane is where it
// moves, so Claude Code's statusline shows the bar without them: polled
// between the lane's frames, its effects would only jump. A lane's frames, and
// a client's that draws the bar itself, always run them.
export const runsEffects = (drawing: Drawing, drawnBy: Renderer): boolean =>
  drawing.by === "feed" ||
  DRAWS_BAR_ITSELF[drawing.client] ||
  isPolled(drawnBy);
export const DRAWING_VAR = "drawing";
export const drawingVar = (
  field: "by" | "fps" | "surface" | "renderer" | "version",
): `drawing.${typeof field}` => `${DRAWING_VAR}.${field}`;

// A session no lane follows.
export const UNFOLLOWED: LaneFeed = { subscribers: 0, fps: 0, shown: true };

// The input variable a lane's feed fact reads back through.
export const laneFeedVar = <F extends keyof LaneFeed>(
  lane: Lane,
  field: F,
): `feeds.${Lane}.${F}` => `feeds.${lane}.${field}`;

// A session no lane follows, on every lane.
export const UNFOLLOWED_FEEDS: LaneFeeds = perLane(() => UNFOLLOWED);

// [LAW:one-source-of-truth] What a lane is sent of a frame's two answers: a
// lane drawing the bar elsewhere draws the bar, and the one drawing it in the
// statusline draws what the statusline shows.
export const answerOf = <Answer>(
  answers: { readonly resp: Answer; readonly statusline: Answer },
  lane: Lane,
): Answer => (LANES[lane].handsOff ? answers.resp : answers.statusline);

// [LAW:parse-dont-validate] The one crossing from a wire string to a Lane.
export function parseLane(raw: unknown): Lane | null {
  return typeof raw === "string" && Object.hasOwn(LANES, raw)
    ? (raw as Lane)
    : null;
}

// The render event's `feeds=` field: each lane following the session as
// `<lane>:<subscribers>sub/<fps>fps/shown|offscreen`, `-` when none does.
export function feedsFact(feeds: LaneFeeds): string {
  return (
    LANE_NAMES.filter((lane) => feeds[lane].subscribers > 0)
      .map((lane) => {
        const { subscribers, fps, shown } = feeds[lane];
        return `${lane}:${subscribers}sub/${fps}fps/${shown ? "shown" : "offscreen"}`;
      })
      .join(",") || "-"
  );
}
