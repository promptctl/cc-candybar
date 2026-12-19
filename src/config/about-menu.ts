import {
  ANIMATION_GROUPS,
  PREVIEW_RATES,
  transitions,
} from "../render/animations.js";
import {
  STARTUP_CHOICES,
  SWITCHES,
  entranceName,
} from "./animation-settings.js";
import { keyedBy } from "./keyed-by.js";
import type { ActionDecl } from "./action.js";
import type {
  ContainerNode,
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
  openDisclosureRef,
  templateLiteral,
} from "./disclosure.js";
import {
  drawingVar,
  RENDERERS,
  RENDERER_NAMES,
  RENDERER_SETTING,
  type Renderer,
} from "./lanes.js";
import { controlApply } from "./setting-control.js";
import {
  ABOUT_GLYPH,
  DEBUG_CLOSED_GLYPH,
  DEBUG_OPEN_GLYPH,
} from "./glyph-library.js";
import { DEBUG_ADDITION, DEBUG_MULTIPLIER } from "./debug-segments.js";
import {
  ANIMATION_KEY as ANIMATION,
  DEBUG_KEY as DEBUG,
  LOOK_PREVIEW,
  PREVIEW_PICK,
  PREVIEW_MULTIPLIER,
  PREVIEW_RATE,
  PREVIEW_SEGMENTS,
  SETTINGS_NS,
} from "./reserved-names.js";

const ABOUT = `${SETTINGS_NS}about`;
export const ABOUT_TOGGLE = `${ABOUT}.toggle`;
const about = openDisclosureRef(ABOUT);
const debug = openDisclosureRef(DEBUG);
const animation = openDisclosureRef(ANIMATION);
const SAMPLE_TOGGLES = [
  [PREVIEW_SEGMENTS, `+${DEBUG_ADDITION}`],
  [PREVIEW_MULTIPLIER, `x${DEBUG_MULTIPLIER}`],
] as const;
const renderer = `.${drawingVar("renderer")}`;
const animated = `(eq .${drawingVar("by")} "feed")`;
const windowed = `(eq .${drawingVar("surface")} "window")`;
const action = (name: string, label: string) =>
  `{{ action "${name}" ${templateLiteral(label)} }}`;

export const ABOUT_TRIGGER = action(ABOUT, ABOUT_GLYPH);
export const OUTSIDE_ABOUT = `{{ not ${disclosureTerm(about)} }}`;

// [LAW:composability] A renderer named in a hint is a choice from Look's
// picker. Only its label is shorter here.
const rendererChoice = (name: Renderer, label: string) =>
  `{{ action "${controlApply(RENDERER_SETTING)}" ${templateLiteral(label)} "${name}" }}`;
const webKit = rendererChoice("web", "WebKit");
const animatedRenderers =
  `${rendererChoice("juiced", "Juiced")}, ` +
  `${rendererChoice("tmux", "Tmux Pane")} or ${webKit}`;

// [LAW:composability] Look and Debug request the same examples. Only
// Debug remembers its last pick and replay rate.
const lookPick = (id: string) => `${LOOK_PREVIEW}.${id}`;
const preview = (id: string, label = "▶ Preview") =>
  action(lookPick(id), label);
export const STARTUP_PREVIEW = {
  template:
    `{{ if eq .startupAnimation.effective "off" }}Startup off` +
    `{{ else if not ${animated} }}Preview needs ${animatedRenderers}` +
    `{{ else if not .transitions.effective }}Enable transitions to preview` +
    keyedBy(STARTUP_CHOICES)
      .names.map((choice) => {
        const id = entranceName(choice);
        return id
          ? `{{ else if eq .startupAnimation.effective "${choice}" }}${preview(id)}`
          : "";
      })
      .join("") +
    "{{ end }}",
};
export const SWITCH_PREVIEW = {
  template:
    `{{ if eq .switchAnimation.effective "off" }}Switch off` +
    `{{ else if not ${windowed} }}Preview needs ${webKit}` +
    `{{ else if not (and .webTransitions.effective .juicedTransitions.effective) }}Enable WebKit and Juiced transitions to preview` +
    Object.entries(SWITCHES)
      .map(([choice, { to }]) => {
        const ids = new Set(Object.values(to));
        const buttons = [...ids].map((id) =>
          preview(
            id,
            ids.size === 1 ? undefined : "▶ " + transitions[id].label,
          ),
        );
        return `{{ else if eq .switchAnimation.effective "${choice}" }}${buttons.join("  ")}`;
      })
      .join("") +
    "{{ end }}",
};

export function aboutMenu(disarm: readonly string[]) {
  const close = `${LOOK_PREVIEW}.close`;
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
  // [LAW:one-type-per-behavior] All three controls are nested disclosures.
  // Rate and replay survive the visit.
  for (const key of [ANIMATION, ...SAMPLE_TOGGLES.map(([key]) => key)]) {
    variables[key] = {
      ...disclosureStateVar(key, DISCLOSURE_CLOSED),
      within: [debug],
    };
    actions[key] = disclosureCycleAction(key, DISCLOSURE_OPEN);
  }
  const segments: Record<string, UnresolvedSegmentDecl> = {
    [DEBUG]: {
      template: disclosureTrigger(DEBUG, DEBUG_CLOSED_GLYPH, DEBUG_OPEN_GLYPH),
    },
    [ANIMATION]: {
      template: disclosureTrigger(ANIMATION, "Animation ▸", "Animation ▾"),
    },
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
      actions[play] = { set: PREVIEW_PICK, to: id };
      const look = lookPick(id);
      actions[look + ".select"] = { set: LOOK_PREVIEW, to: id };
      actions[look] = { do: [look + ".select", close] };
      replay.push(
        `{{ if and ${available} (eq .${PREVIEW_PICK} "${id}") }}  ${action(play, "↻ Replay last")}{{ end }}`,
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
    return `{{ if eq .${PREVIEW_RATE} ${templateLiteral(id)} }}[${label}]{{ else }}${action(choose, label)}{{ end }}`;
  });
  const examples: ContainerNode = {
    kind: "container",
    direction: "vertical",
    children: [
      cell(
        "animations",
        `Speed · ${rates.join("  ")}${replay.join("")}`,
        `{{ ${animated} }}`,
      ),
      ...groups,
      cell(
        "polling",
        `Animations need ${animatedRenderers}`,
        `{{ not ${animated} }}`,
      ),
      cell(
        "pixels",
        `Transitions and effects need ${webKit}`,
        `{{ and ${animated} (not ${windowed}) }}`,
      ),
    ],
  };
  const counts = SAMPLE_TOGGLES.map(([key, label]) =>
    disclosureTrigger(key, label, `[${label}]`),
  );
  const tools: ContainerNode = {
    kind: "container",
    direction: "horizontal",
    children: [
      disclosureNode(ANIMATION, animation, examples, "drop"),
      cell("segments", `Segments · ${counts.join("  ")}`),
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
      disclosureNode(DEBUG, debug, tools, "drop"),
    ],
  };
  return { variables, actions, segments, body };
}
