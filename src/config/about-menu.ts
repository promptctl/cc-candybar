import {
  ANIMATION_GROUPS,
  PREVIEW_RATES,
} from "../render/animation-examples.js";
import { AUTOMATIC, ENTRANCES } from "./animation-settings.js";
import type { ActionDecl } from "./action.js";
import type {
  ContainerNode,
  DisclosureRef,
  LayoutNode,
  UnresolvedSegmentDecl,
  VariableDecl,
} from "./dsl-types.js";
import { SETTINGS_ANCHOR, SETTINGS_REF } from "./door.js";
import {
  DISCLOSURE_CLOSED,
  DISCLOSURE_OPEN,
  disclosureCycleAction,
  disclosureGate,
  disclosureNode,
  disclosureStateVar,
  disclosureTerm,
  disclosureTrigger,
  templateLiteral,
} from "./disclosure.js";
import { drawingVar, RENDERERS, RENDERER_NAMES } from "./lanes.js";
import {
  LOOK_PREVIEW,
  PREVIEW_PICK,
  PREVIEW_RATE,
  SETTINGS_NS,
} from "./reserved-names.js";

const ABOUT = `${SETTINGS_NS}about`;
export const ABOUT_TOGGLE = `${ABOUT}.toggle`;
const DEBUG = `${SETTINGS_NS}debug`;
const about: DisclosureRef = {
  key: ABOUT,
  variable: ABOUT,
  member: DISCLOSURE_OPEN,
};
const debug: DisclosureRef = {
  key: DEBUG,
  variable: DEBUG,
  member: DISCLOSURE_OPEN,
};
const renderer = `.${drawingVar("renderer")}`;
const animated = `(eq .${drawingVar("by")} "feed")`;
const windowed = `(eq .${drawingVar("surface")} "window")`;
const action = (name: string, label: string) =>
  `{{ action "${name}" ${templateLiteral(label)} }}`;

export const ABOUT_BUTTON = action(ABOUT, "⁈");
export const OUTSIDE_ABOUT = `{{ not ${disclosureTerm(about)} }}`;

// [LAW:composability] Look and Debug request the same examples. Only
// Debug remembers its last pick and replay rate.
const lookPick = (id: string) => `${LOOK_PREVIEW}.${id}`;
const preview = (id: string, label = "▶ Preview") =>
  action(lookPick(id), label);
export const STARTUP_PREVIEW = {
  template:
    `{{ if eq .startupAnimation.effective "off" }}Startup off` +
    `{{ else if not ${animated} }}Preview needs Juiced, Tmux Pane or WebKit` +
    `{{ else if not .transitions.effective }}Enable transitions to preview` +
    `{{ else if eq .startupAnimation.effective "auto" }}` +
    preview(AUTOMATIC.statusline, "▶ Preview Juiced") +
    "  " +
    preview(AUTOMATIC.pane, "▶ Preview Tmux Pane") +
    Object.keys(ENTRANCES)
      .map(
        (id) =>
          `{{ else if eq .startupAnimation.effective "${id}" }}${preview(id)}`,
      )
      .join("") +
    "{{ end }}",
};
export const SWITCH_PREVIEW = {
  template:
    `{{ if eq .switchAnimation.effective "off" }}Switch off` +
    `{{ else if not ${windowed} }}Preview needs WebKit` +
    `{{ else if not (and .webTransitions.effective .juicedTransitions.effective) }}Enable WebKit and Juiced transitions to preview` +
    `{{ else if eq .switchAnimation.effective "shatter" }}${preview("shatter")}` +
    `{{ else }}${preview("toJuiced", "▶ Enter Juiced")}  ${preview("fromJuiced", "▶ Leave Juiced")}{{ end }}`,
};

// [LAW:locality-or-seam] The open door carries the switch, so both views
// keep the same two targets. Its ordinary tabs stay where the user left them.
export function aboutMenu(disarm: readonly string[]) {
  const close = `${DEBUG}.close`;
  const variables: Record<string, VariableDecl> = {
    [ABOUT]: {
      ...disclosureStateVar(ABOUT, DISCLOSURE_CLOSED),
      within: [SETTINGS_REF],
    },
    [DEBUG]: {
      ...disclosureStateVar(DEBUG, DISCLOSURE_CLOSED),
      within: [about],
    },
    [LOOK_PREVIEW]: { kind: "state", key: LOOK_PREVIEW, default: "" },
    [PREVIEW_PICK]: { kind: "state", key: PREVIEW_PICK, default: "" },
    [PREVIEW_RATE]: {
      kind: "state",
      key: PREVIEW_RATE,
      default: PREVIEW_RATES[0].id,
    },
  };
  const actions: Record<string, ActionDecl> = {
    [ABOUT]: { do: [ABOUT_TOGGLE, ...disarm] },
    [ABOUT_TOGGLE]: disclosureCycleAction(ABOUT, DISCLOSURE_OPEN),
    [DEBUG]: disclosureCycleAction(DEBUG, DISCLOSURE_OPEN),
    [close]: { set: SETTINGS_ANCHOR, to: DISCLOSURE_CLOSED },
  };
  const segments: Record<string, UnresolvedSegmentDecl> = {
    [DEBUG]: { template: disclosureTrigger(DEBUG, "Debug ▸", "Debug ▾") },
  };
  const cell = (name: string, template: string, when?: string): LayoutNode => {
    const id = `${DEBUG}.${name}`;
    segments[id] = { template, when };
    return { kind: "segment", name: id };
  };
  const replay: string[] = [];
  const groups = ANIMATION_GROUPS.map((group, index) => {
    const available = group.kind === "impact" ? windowed : animated;
    const choices = Object.entries(group.examples).map(([id, { label }]) => {
      const play = `${DEBUG}.play.${id}`;
      const pick = `${DEBUG}.pick.${id}`;
      actions[pick] = { set: PREVIEW_PICK, to: id };
      actions[play] = { do: [pick, close] };
      const look = lookPick(id);
      actions[look + ".select"] = { set: LOOK_PREVIEW, to: id };
      actions[look] = { do: [look + ".select", close] };
      replay.push(
        `{{ if and ${available} (eq .${PREVIEW_PICK} "${id}") }}${action(play, "↻ Replay last")} {{ end }}`,
      );
      return action(play, label);
    });
    return cell(
      "group" + index,
      `${group.label} · ${choices.join("  ")}`,
      `{{ ${available} }}`,
    );
  });
  const rates = PREVIEW_RATES.map(({ id, label }) => {
    const choose = `${DEBUG}.speed.${id}`;
    actions[choose] = { set: PREVIEW_RATE, to: id };
    return `{{ if eq .${PREVIEW_RATE} "${id}" }}[${label}]{{ else }}${action(choose, label)}{{ end }}`;
  });
  const examples: ContainerNode = {
    kind: "container",
    direction: "vertical",
    children: [
      cell(
        "animations",
        `Animations · ${replay.join("")}${rates.join("  ")}`,
        `{{ ${animated} }}`,
      ),
      ...groups,
      cell(
        "polling",
        "Animations need Juiced, Tmux Pane or WebKit",
        `{{ not ${animated} }}`,
      ),
      cell(
        "pixels",
        "Transitions and effects need WebKit",
        `{{ and ${animated} (not ${windowed}) }}`,
      ),
    ],
  };
  const body: ContainerNode = {
    kind: "container",
    direction: "horizontal",
    when: disclosureGate(about),
    children: [
      cell(
        "version",
        `About · Candybar{{ with .${drawingVar("version")} }} v{{ . }}{{ end }}`,
      ),
      cell(
        "renderer",
        RENDERER_NAMES.map(
          (name) =>
            `{{ if eq ${renderer} "${name}" }}${RENDERERS[name].label}{{ end }}`,
        ).join(""),
      ),
      disclosureNode(DEBUG, debug, examples, "drop"),
    ],
  };
  return { variables, actions, segments, body };
}
