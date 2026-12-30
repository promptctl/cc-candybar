import {
  ENTRANCES,
  SWITCH_CHOICES,
  entranceName,
  switchName,
  type StartupAnimation,
  type SwitchAnimation,
} from "../config/animation-settings.js";
import { keyedBy } from "../config/keyed-by.js";
import type { AnimationRenderer } from "./encodings.js";
import {
  glyphPaints,
  labelOrders,
  type GlyphAnimation,
} from "./glyph-motion.js";
import {
  lettering,
  responseOnly,
  shatter,
  type Composition,
} from "./impact.js";

// [LAW:one-source-of-truth] Each group names its drawing requirements
// once. The menu lists these same examples that the renderer runs.
interface Example<Motion> {
  readonly label: string;
  readonly motion: Motion;
}

type Group = { readonly label: string } & (
  | {
      readonly kind: "glyph";
      readonly examples: Readonly<Record<string, Example<GlyphAnimation>>>;
    }
  | {
      readonly kind: "impact";
      readonly examples: Readonly<Record<string, Example<Composition>>>;
    }
);

// [LAW:composability] A cell animation can play directly in ANSI or
// on WebKit's fitted rows. Only WebKit can also move the pixels.
export const entrances = keyedBy(ENTRANCES).record((id) => {
  const { label, order, paint } = ENTRANCES[id];
  return {
    label,
    motion: { schedule: labelOrders[order], glyphs: glyphPaints[paint] },
  };
});

export function startupMotion(choice: StartupAnimation) {
  const id = entranceName(choice);
  return id && entrances[id].motion;
}

const letters = lettering(glyphPaints.scramble);
export const transitions = {
  shatter: { label: SWITCH_CHOICES.shatter.label, motion: shatter },
  scrambleIn: {
    label: "Shatter → Scramble",
    motion: { ...shatter, enter: letters },
  },
  backspaceOut: {
    label: "Backspace → Assemble",
    motion: { ...shatter, exit: letters },
  },
};

export function switchMotion(to: AnimationRenderer, choice?: SwitchAnimation) {
  const id = switchName(to, choice);
  return id && transitions[id].motion;
}

export const ANIMATION_GROUPS: readonly Group[] = [
  {
    label: "Startup",
    kind: "glyph",
    examples: entrances,
  },
  {
    label: "Transitions",
    kind: "impact",
    examples: transitions,
  },
  {
    label: "Effects",
    kind: "impact",
    examples: {
      recoil: { label: "Recoil", motion: responseOnly("shift") },
      flash: { label: "Flash", motion: responseOnly("light") },
    },
  },
];

export const PREVIEW_RATES = [
  { id: "normal", label: "1×", rate: 1 },
  { id: "half", label: "½×", rate: 0.5 },
  { id: "quarter", label: "¼×", rate: 0.25 },
] as const;

export interface WindowImpactPreview {
  readonly barRows: readonly number[];
  readonly seed: number;
  readonly rate: number;
  readonly id: string;
}

export type WindowPreview = { readonly sequence: number } & (
  | ({ readonly kind: "impact" } & WindowImpactPreview)
  | { readonly kind: "glyph" }
);

export function previewMotion(id: string): Composition {
  for (const group of ANIMATION_GROUPS)
    if (group.kind === "impact" && Object.hasOwn(group.examples, id))
      return group.examples[id]!.motion;
  throw new Error(`Unknown window animation "${id}"`);
}
