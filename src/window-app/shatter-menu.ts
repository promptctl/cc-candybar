import { placementIdentity } from "../render/part.js";
import type { Segment } from "./shatter-layout.js";
import {
  shatterMotion,
  type ShatterStyle,
  type VisibleSegment,
} from "./shatter-motion.js";

// Only one side paints the retained labels. They consume no beats,
// ignitions or physical bodies.
type Retained = ({ kind: "hidden" } | { kind: "held" }) & {
  readonly scramble: false;
  readonly lettering?: never;
};
export type PaintedSegment = VisibleSegment | Retained;
export interface PaintedFrame {
  time: number;
  idle: boolean;
  outgoing: readonly PaintedSegment[];
  incoming: readonly PaintedSegment[];
}

interface Label {
  readonly segment: Segment;
  readonly menuRow?: string;
}

// A trigger and several drops can share one placement. A wrapped drop
// keeps its logical row and placement through a change of geometry.
function changing(layout: readonly Label[], other: readonly Label[]) {
  const shared = new Set(other.map(identity));
  const moving: Segment[] = [];
  const slots = layout.map((label) => {
    if (label.menuRow === undefined || shared.has(identity(label))) return;
    return moving.push(label.segment) - 1;
  });
  return {
    moving,
    paint(states: readonly VisibleSegment[], retained: Retained) {
      // No moving labels means this entire side is covered by the other.
      return !moving.length || moving.length === layout.length
        ? states
        : slots.map((i) => (i === undefined ? retained : states[i]!));
    },
  };
}

function identity({ menuRow, segment }: Label) {
  return placementIdentity(segment.group, menuRow);
}

const hidden: Retained = { kind: "hidden", scramble: false };
const held: Retained = { kind: "held", scramble: false };

export function menuMotion(
  source: readonly Label[],
  next: readonly Label[],
  seed: number,
  style?: ShatterStyle,
) {
  const exit = changing(source, next);
  const entry = changing(next, source);
  if (!exit.moving.length && !entry.moving.length) return;
  // A drop can sit between two bar rows. On close, keep the upper row
  // above the departing drop until its space is returned to the terminal.
  const closing = !entry.moving.length;
  const motion = shatterMotion(exit.moving, entry.moving, seed, style);
  return {
    dispose: motion.dispose,
    sample(seconds: number): PaintedFrame {
      const frame = motion.sample(seconds);
      return {
        time: frame.time,
        idle: frame.idle,
        outgoing: exit.paint(frame.outgoing, closing ? held : hidden),
        incoming: entry.paint(frame.incoming, closing ? hidden : held),
      };
    },
  };
}
