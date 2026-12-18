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
  ANIMATION_KEY as ANIMATION,
  DEBUG_KEY as DEBUG,
  LOOK_PREVIEW,
  PREVIEW_PICK,
  PREVIEW_RATE,
  PREVIEW_SEGMENTS,
  SETTINGS_NS,
} from "./reserved-names.js";

const ABOUT = `${SETTINGS_NS}about`;
export const ABOUT_TOGGLE = `${ABOUT}.toggle`;
const disclosure = (key: string): DisclosureRef => ({
  key,
  variable: key,
  member: DISCLOSURE_OPEN,
});
const about = disclosure(ABOUT);
const debug = disclosure(DEBUG);
const renderer = `.${drawingVar("renderer")}`;
const animated = `(eq .${drawingVar("by")} "feed")`;
const windowed = `(eq .${drawingVar("surface")} "window")`;
const action = (name: string, label: string) =>
  `{{ action "${name}" ${templateLiteral(label)} }}`;
const choice = (key: string, value: string, name: string, label: string) =>
  `{{ if eq .${key} "${value}" }}[${label}]{{ else }}${action(name, label)}{{ end }}`;

const SAMPLES = [
  "Mint",
  "Nougat",
  "Toffee",
  "Caramel",
  "Fudge",
  "Truffle",
  "Honeycomb",
  "Praline",
  "Taffy",
  "Cocoa",
  "Marshmallow",
  "Ganache",
  "Almond",
  "Hazelnut",
  "Wafer",
  "Butterscotch",
];
const COUNTS = [4, 8, SAMPLES.length];

export const ABOUT_BUTTON = action(ABOUT, "􀅴");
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
    `{{ else if not ${windowed} }}Preview needs WebKit` +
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

// [LAW:locality-or-seam] The open door carries the switch, so both views
// keep the same two targets. Its ordinary tabs stay where the user left them.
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
    [ANIMATION]: disclosureStateVar(ANIMATION, DISCLOSURE_CLOSED),
    [PREVIEW_SEGMENTS]: {
      ...disclosureStateVar(PREVIEW_SEGMENTS, DISCLOSURE_CLOSED),
      within: [debug],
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
    [ANIMATION]: disclosureCycleAction(ANIMATION, DISCLOSURE_OPEN),
    [PREVIEW_SEGMENTS]: { set: PREVIEW_SEGMENTS, to: DISCLOSURE_CLOSED },
    [close]: { set: SETTINGS_ANCHOR, to: DISCLOSURE_CLOSED },
  };
  const segments: Record<string, UnresolvedSegmentDecl> = {
    [DEBUG]: { template: disclosureTrigger(DEBUG, "Debug ▸", "Debug ▾") },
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
    return choice(PREVIEW_RATE, id, choose, label);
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
  // [LAW:composability] One accordion inside Debug. Its members clear
  // with Debug and stay put while Animation opens and closes.
  const counts = [
    choice(PREVIEW_SEGMENTS, DISCLOSURE_CLOSED, PREVIEW_SEGMENTS, "Original"),
    ...COUNTS.map((count) => {
      const name = `${PREVIEW_SEGMENTS}.${count}`;
      actions[name] = disclosureCycleAction(PREVIEW_SEGMENTS, String(count));
      return choice(PREVIEW_SEGMENTS, String(count), name, `+${count}`);
    }),
  ];
  // [LAW:one-source-of-truth] Each choice shows a prefix of the same
  // placements, so the fitter and animation players see ordinary bar cells.
  const sampleRow: ContainerNode = {
    kind: "container",
    direction: "horizontal",
    when: disclosureGate(debug),
    children: SAMPLES.map((label, index) => {
      const sizes = COUNTS.filter((n) => n > index).map((n) => `"${n}"`);
      return cell(
        `sample${index}`,
        label,
        `{{ eq .${PREVIEW_SEGMENTS} ${sizes.join(" ")} }}`,
      );
    }),
  };
  const tools: ContainerNode = {
    kind: "container",
    direction: "horizontal",
    children: [
      disclosureNode(ANIMATION, disclosure(ANIMATION), examples, "drop"),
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
  return { variables, actions, segments, body, sampleRow };
}
