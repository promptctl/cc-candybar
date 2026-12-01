// Typing a slash line into a session's Claude Code, over an edge that reads
// its pane and types into it. The host's acts type through the one edge the
// daemon is given (the tmux one is src/claude-input/edge.ts).
//
// [LAW:effects-at-boundaries] The two tmux calls — read the pane, type into
// it — live behind `ClaudeInputEdge`; whether to type is `typeSlash`'s fold
// over pure facts (the session's recorded tmux hint, promptState).
//
// [LAW:single-enforcer] tmux is the only route: the client reports the
// session's tmux socket, server and pane (src/tmux-hint.ts), so the keys reach
// THAT pane and nothing else: a server replaced at the socket refuses them.
// Outside tmux there is no pane to address, and typing into whatever window
// has focus is exactly what this must never do.

import type { SessionPane, TmuxHint } from "../tmux-hint.js";
import { promptState, REFUSALS, type PaneSnapshot } from "./prompt-screen.js";
import type { SlashLine } from "./slash-line.js";

// What reading a pane gives: its screen, or the reason there is none to read
// (its server is gone or replaced).
export type PaneRead =
  | { readonly kind: "screen"; readonly snapshot: PaneSnapshot }
  | { readonly kind: "refused"; readonly reason: string };

export interface ClaudeInputEdge {
  // Both throw naming tmux's own failure, and answer with a refusal for a pane
  // whose server is gone. `type` also refuses when a different line was typed
  // too recently to type this one; a repeat of the line just typed is typed.
  readonly read: (hint: TmuxHint) => Promise<PaneRead>;
  readonly type: (hint: TmuxHint, line: SlashLine) => Promise<Typed>;
}

export type Typed =
  | { readonly kind: "typed" }
  | { readonly kind: "refused"; readonly reason: string };

export type TypeResult =
  | { readonly kind: "typed"; readonly pane: string }
  | { readonly kind: "refused"; readonly reason: string };

// A slash line typed into a pane, once the prompt there reads ready.
export type SlashTyper = (
  pane: TmuxHint,
  line: SlashLine,
) => Promise<TypeResult>;

// A slash line typed into the session's pane: refused for a session whose
// client reported none, and otherwise typed into it (`typeInPane`).
export async function typeSlash(
  type: SlashTyper,
  pane: SessionPane,
  line: SlashLine,
): Promise<TypeResult> {
  return pane.kind === "refused" ? pane : type(pane.hint, line);
}

// A slash line typed into `tmux`, once the prompt there reads ready.
export const typeInPane =
  (edge: ClaudeInputEdge) =>
  async (tmux: TmuxHint, line: SlashLine): Promise<TypeResult> => {
    const read = await edge.read(tmux);
    if (read.kind === "refused") return read;
    const state = promptState(read.snapshot);
    if (state.kind !== "ready") {
      return { kind: "refused", reason: REFUSALS[state.kind] };
    }
    const typed = await edge.type(tmux, line);
    return typed.kind === "typed" ? { kind: "typed", pane: tmux.pane } : typed;
  };
