// What a pointer does to a region: a button, alone or with modifiers held.
// `left` is the plain click every link carries; any other gesture is a binding
// the tmux bar pane delivers (src/bar-pane).
//
// [LAW:one-source-of-truth] A gesture has one spelling, so the config's `on:`
// keys, a published link's gesture and a pane's decoded press all meet as the
// same string.

import type { Asked } from "../utils/outcome.js";

export const BUTTONS = ["left", "middle", "right"] as const;
export type Button = (typeof BUTTONS)[number];

// The one order modifiers are spelled in.
export const MODIFIERS = ["ctrl", "alt", "shift"] as const;
export type Modifier = (typeof MODIFIERS)[number];

export interface Gesture {
  readonly button: Button;
  readonly modifiers: ReadonlySet<Modifier>;
}

// A gesture as one canonical string: `[ctrl+][alt+][shift+]<button>`.
export type GestureName = string;

// A matching primary click does not make neighbouring pointer regions
// interchangeable. Either can have a different modified click.
export function sameBindings(
  a: Readonly<Record<GestureName, string>>,
  b: Readonly<Record<GestureName, string>>,
) {
  return (
    a === b ||
    (Object.keys(a).length === Object.keys(b).length &&
      Object.entries(b).every(([gesture, link]) => a[gesture] === link))
  );
}

export const PLAIN_CLICK: GestureName = "left";

export function gestureName({ button, modifiers }: Gesture): GestureName {
  return [...MODIFIERS.filter((m) => modifiers.has(m)), button].join("+");
}

// [LAW:parse-dont-validate] The only way a config's spelling becomes a
// gesture. Any order of modifiers is read, and the canonical name is what the
// gesture carries on, so two spellings of one gesture can't be two bindings.
export function parseGesture(text: string): Asked<Gesture> {
  const words = text.split("+");
  const last = words.pop();
  const button = BUTTONS.find((b) => b === last);
  if (button === undefined)
    return {
      kind: "failed",
      reason: `"${text}" is not a gesture: it ends in a button (${BUTTONS.join(", ")}), after any of ${MODIFIERS.join(", ")} joined by +`,
    };
  const modifiers = new Set<Modifier>();
  for (const word of words) {
    const modifier = MODIFIERS.find((m) => m === word);
    if (modifier === undefined)
      return {
        kind: "failed",
        reason: `"${text}" is not a gesture: "${word}" is not a modifier (${MODIFIERS.join(", ")})`,
      };
    if (modifiers.has(modifier))
      return {
        kind: "failed",
        reason: `"${text}" is not a gesture: it names ${modifier} twice`,
      };
    modifiers.add(modifier);
  }
  return { kind: "ok", value: { button, modifiers } };
}

// What a surface delivers to the draw: gestures, and hover, which no link
// carries and only a follower that sees the pointer move can report.
export const HOVER = "hover";
export type Delivered = GestureName | typeof HOVER;

// [LAW:one-source-of-truth] A press qualifies the current hover. It can't
// name a second action. Older followers report only the action (null for
// blank space or an unnamed link).
export interface Hover {
  readonly hover: string | null;
  readonly mouseDown?: boolean;
}

export const sameHover = (a: Hover, b: Hover): boolean =>
  a.hover === b.hover && !!a.mouseDown === !!b.mouseDown;

// The pointer lives as long as its owner's subscription, never in session state.
export interface Pointer extends Hover {
  readonly gestures: readonly Delivered[];
}

// [LAW:one-source-of-truth] Every gesture a pane can decode: each button with
// each subset of the modifiers, in canonical spelling. What a pane with a
// working mouse says it delivers, beside hover.
export const ALL_GESTURES: readonly GestureName[] = BUTTONS.flatMap((button) =>
  Array.from({ length: 1 << MODIFIERS.length }, (_, bits) =>
    gestureName({
      button,
      modifiers: new Set(MODIFIERS.filter((_m, i) => (bits & (1 << i)) !== 0)),
    }),
  ),
);

// All authored spellings of each deliverable binding. The modifier and
// button vocabulary and the canonical grouping are the same as parseGesture.
function modifierOrders(remaining: readonly Modifier[]): Modifier[][] {
  return [
    [],
    ...remaining.flatMap((head) =>
      modifierOrders(remaining.filter((m) => m !== head)).map((tail) => [
        head,
        ...tail,
      ]),
    ),
  ];
}
export function gestureBindingSpellings(): ReadonlyArray<readonly string[]> {
  const candidates = [
    HOVER,
    ...modifierOrders(MODIFIERS).flatMap((order) =>
      BUTTONS.map((button) => [...order, button].join("+")),
    ),
  ];
  const groups = new Map<string, string[]>();
  for (const spelling of candidates) {
    const parsed = parseOneDelivered(spelling);
    if (parsed.kind !== "ok" || parsed.value === PLAIN_CLICK) continue;
    const aliases = groups.get(parsed.value) ?? [];
    aliases.push(spelling);
    groups.set(parsed.value, aliases);
  }
  return [...groups.values()];
}

// [LAW:parse-dont-validate] The one spelling of a gesture or hover, read:
// what an action's `on:` key and a pane's delivered list are both made of.
export function parseOneDelivered(entry: unknown): Asked<Delivered> {
  if (typeof entry !== "string")
    return {
      kind: "failed",
      reason: `a delivered gesture is a string: got ${JSON.stringify(entry)}`,
    };
  if (entry === HOVER) return { kind: "ok", value: HOVER };
  const gesture = parseGesture(entry);
  return gesture.kind === "ok"
    ? { kind: "ok", value: gestureName(gesture.value) }
    : gesture;
}

// [LAW:parse-dont-validate] A pane's list of what it delivers, read once: each
// entry canonical, a repeat read once, and a spelling that is neither a gesture
// nor hover refused by name.
export function parseDelivered(
  entries: readonly unknown[],
): Asked<readonly Delivered[]> {
  const delivered: Delivered[] = [];
  for (const entry of entries) {
    const name = parseOneDelivered(entry);
    if (name.kind !== "ok") return name;
    if (!delivered.includes(name.value)) delivered.push(name.value);
  }
  return { kind: "ok", value: delivered };
}
