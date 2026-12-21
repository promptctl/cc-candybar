// The frames of a renderer's answer as the host holds them: each with the
// daemon events it showed as a list.
//
// [LAW:parse-dont-validate] A renderer names those events only on a frame
// that showed some, so a frame off the wire may carry no list: the field is
// optional there, and every renderer build the host takes leaves it out of a
// frame that showed none. That absence is read here, once, where the host
// takes an answer, and every type past here holds a list, so nothing inland
// asks whether one is there.

import type { SessionId } from "./foundations/session-id.js";
import type {
  Effect,
  FeedFrame,
  Present,
  PushedFrame,
  RendererOutput,
  RequestId,
  Timed,
} from "../renderer-interface/interface.js";
import type { DaemonEvent } from "../utils/event-hold.js";

// The daemon events a frame showed, which its delivery answers. A frame that
// showed none holds the empty list.
interface Shown {
  readonly displayedEvents: readonly DaemonEvent[];
}

export type HeardPresent = Present & Shown;
export type HeardEffect = Exclude<Effect, Present> | HeardPresent;

// [LAW:one-source-of-truth] The delivery and the cache must wait for
// the very same receipt even if a peer sent competing presentations.
export function firstPresent(
  effects: readonly HeardEffect[],
  session: SessionId,
  request: RequestId,
) {
  return effects.find(
    (effect): effect is HeardPresent =>
      effect.kind === "present" &&
      effect.session === session &&
      effect.request === request,
  );
}

type Drawn = Extract<FeedFrame, { readonly kind: "drawn" }>;
export type HeardFeedFrame = Exclude<FeedFrame, Drawn> | (Drawn & Shown);
export interface HeardFrame {
  readonly session: SessionId;
  readonly frame: HeardFeedFrame;
}

// A turn or an output whose frames the host has read.
export type Heard<O> = {
  readonly [K in keyof O]: K extends "effects"
    ? readonly HeardEffect[]
    : K extends "frames"
      ? readonly HeardFrame[]
      : O[K];
};

const shown = <F extends Partial<Shown>>(frame: F): F & Shown => ({
  ...frame,
  displayedEvents: frame.displayedEvents ?? [],
});

export const heardFrame = ({ session, frame }: PushedFrame): HeardFrame => ({
  session,
  frame: frame.kind === "drawn" ? shown(frame) : frame,
});

export function heardOutput(
  output: Timed<RendererOutput>,
): Heard<Timed<RendererOutput>> {
  return {
    ...output,
    effects: output.effects.map((effect) =>
      effect.kind === "present" ? shown(effect) : effect,
    ),
    frames: output.frames.map(heardFrame),
  };
}
