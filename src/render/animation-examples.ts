import {
  ENTRANCES,
  type SwitchAnimation,
} from "../config/animation-settings.js";
import { keyedBy } from "../config/keyed-by.js";
import { scrambleIn, typeIn, type GlyphAnimation } from "./glyph-motion.js";
import {
  fromJuiced,
  responseOnly,
  shatter,
  toJuiced,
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

// [LAW:composability] The four entrances are two orders and two paints.
const orders = { forward: scrambleIn.schedule, reverse: typeIn.schedule };
const paints = { scramble: scrambleIn.glyphs, typeIn: typeIn.glyphs };
export const entrances = keyedBy(ENTRANCES).record((id) => {
  const { label, order, paint } = ENTRANCES[id];
  return {
    label:
      id === "scramble"
        ? "Juiced · Scramble"
        : id === "typeIn"
          ? "Tmux Pane · Type In"
          : label,
    motion: { schedule: orders[order], glyphs: paints[paint] },
  };
});

export function switchMotion(choice: SwitchAnimation, intoTerminal: boolean) {
  if (choice === "off") return;
  return choice === "shatter" ? shatter : intoTerminal ? toJuiced : fromJuiced;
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
    examples: {
      shatter: { label: "Shatter & Assemble", motion: shatter },
      toJuiced: { label: "Enter Juiced", motion: toJuiced },
      fromJuiced: { label: "Leave Juiced", motion: fromJuiced },
    },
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

export interface WindowPreview {
  readonly barRows: readonly number[];
  readonly seed: number;
  readonly rate: number;
  readonly motion: Composition;
}
