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
// where it was refused, or where the first item it has no form for is.
export interface UnreadEntry {
  readonly kind: "unread-turn";
  readonly where: string;
}

// A recorded turn this build cannot read, and where in it.
export interface UnreadTurn extends Pick<UnreadEntry, "where"> {
  readonly turn: number;
}

// [LAW:no-silent-failure] A recording another build made can hold a turn
// this build cannot read. That turn is not replayed and the rest are, and a
// replay with such a turn is never called verified.
export type Replayed =
  | { readonly kind: "verified"; readonly turns: number }
  | {
      readonly kind: "unread";
      readonly turns: number;
      readonly unread: readonly [UnreadTurn, ...UnreadTurn[]];
    };
