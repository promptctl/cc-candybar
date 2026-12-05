import type {
  EventInput,
  RendererBoot,
  RendererConstruction,
  RendererOutput,
} from "./interface.js";

// [LAW:effects-at-boundaries] A recording keeps the core's construction
// result and completed turns. PIDs, transport timing and host receipt names
// belong to the process that observed the turns.
// [LAW:one-source-of-truth] An entry is read back through the parse its type
// generates (./wire-parse.generated.ts), as a live line is: a recording made
// by another build replays for what it holds, and carries no version.
export type RecordedConstruction =
  | Omit<Extract<RendererConstruction, { kind: "built" }>, "renderer">
  | Extract<RendererConstruction, { kind: "refused" }>;

export type RecordingEntry =
  | {
      readonly kind: "boot";
      readonly input: RendererBoot;
      readonly result: RecordedConstruction;
    }
  | {
      readonly kind: "turn";
      readonly input: EventInput;
      readonly output: RendererOutput;
    }
  | { readonly kind: "end"; readonly turns: number };

// A turn line as a replay reads it when this build cannot read it whole:
// what it cannot read, each said in full, and the turn's input when that
// reads whole, since only then can the renderer take the turn.
export interface UnreadEntry {
  readonly kind: "unread-turn";
  readonly said: readonly [string, ...string[]];
  readonly input: EventInput | null;
}

// A recorded turn this build cannot read, and what of it.
export interface UnreadTurn extends Pick<UnreadEntry, "said"> {
  readonly turn: number;
}

// [LAW:no-silent-failure] A recording another build made can hold a turn
// this build cannot read. Its output is not checked, its input is taken when
// it reads whole, the rest replay, and a replay with such a turn is never
// called verified.
export type Replayed =
  | { readonly kind: "verified"; readonly turns: number }
  | {
      readonly kind: "unread";
      readonly turns: number;
      readonly unread: readonly [UnreadTurn, ...UnreadTurn[]];
    };
