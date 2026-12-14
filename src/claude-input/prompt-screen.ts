// Whether an agent's tmux pane is at a prompt a typed command can land in —
// read off the pane itself, because nothing else knows.
//
// [LAW:locality-or-seam] Each coding agent that supports pane typing supplies
// a `PromptDriver` describing its tmux capture flags, optional stash key,
// screen-to-PromptState detector, refusal wording, and pre-flight refusal
// checks. Core input code (typing.ts, edge.ts, acts.ts, verbs/index.ts)
// dispatches through `PromptDriver` with zero agent-name conditionals.

import type { JsonValue } from "../var-system/types.js";

export interface PaneSnapshot {
  // tmux's `#{pane_in_mode}`: copy mode, view mode, or any other mode.
  readonly inMode: boolean;
  readonly screen: readonly string[];
  // Optional ANSI-preserved capture (`capture-pane -p -e`), requested by
  // drivers whose captureFlags include `-e`.
  readonly styledScreen?: readonly string[];
}

export type PromptState =
  | { readonly kind: "ready" }
  | { readonly kind: "in-mode" }
  | { readonly kind: "stashed" }
  | { readonly kind: "draft" }
  | { readonly kind: "no-prompt" };

export type PromptRefusalKind = Exclude<PromptState["kind"], "ready">;

// [LAW:dataflow-not-control-flow] Everything the pane input pipeline needs to
// know about one agent's prompt UI, carried as data + pure predicates.
export interface PromptDriver {
  // Flags passed to `tmux capture-pane` before `-t <pane>` (e.g. `["-p"]` or
  // `["-p", "-e"]`). When `"-e"` is present, `edge.ts` preserves raw lines in
  // `styledScreen` and strips SGR into `screen`.
  readonly captureFlags: readonly string[];
  // Optional key sent to stash a draft before pasting (e.g. `"C-s"` for Claude
  // Code), or `null` when the agent has no stash shortcut.
  readonly stashKey: string | null;
  // Pure classification of the captured pane snapshot.
  detectPrompt(snapshot: PaneSnapshot): PromptState;
  // User-facing refusal reason for each non-ready state.
  readonly refusals: Readonly<Record<PromptRefusalKind, string>>;
  // Optional pre-flight refusal derived from the session's live sighting
  // fields before touching tmux (e.g. pending confirmation dialog or Vim mode).
  preflightRefusal(
    fields: Readonly<Record<string, JsonValue>> | undefined,
    line: string,
  ): string | null;
}

// Strips CSI SGR sequences (ESC `[` ... `m`) when reading plain text from an
// ANSI-preserved capture.
const ESC = String.fromCharCode(0x1b);
const SGR_RE = new RegExp(`${ESC}\\[[0-9;]*m`, "g");

export function stripSgr(line: string): string {
  return line.replace(SGR_RE, "");
}

// The input box is the last two full-width horizontal rules on the screen with
// the agent's prompt glyph directly under the first.
const RULE = /^─{20,}/;

export interface InputBox {
  readonly hint: string;
  readonly prompt: string;
  readonly styledPrompt: string | undefined;
}

// [LAW:one-source-of-truth] Shared rule-framed input box locator reused by
// drivers whose TUI draws a prompt row between two full-width rules.
export function inputBoxWith(
  snapshot: PaneSnapshot,
  promptPattern: RegExp,
): InputBox | null {
  const lines = snapshot.screen.map((l) => l.trimEnd());
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
  const top = rules.at(-2);
  if (top === undefined || !promptPattern.test(lines[top + 1] ?? ""))
    return null;
  const bottom = rules.at(-1);
  return {
    hint: lines[top - 1] ?? "",
    prompt: lines.slice(top + 1, bottom).join("\n"),
    styledPrompt:
      snapshot.styledScreen === undefined
        ? undefined
        : snapshot.styledScreen.slice(top + 1, bottom).join("\n"),
  };
}

// ─── Claude Code PromptDriver ────────────────────────────────────────────────
//
// Measured on Claude Code 2.1.284 inside tmux (brandon-context-ceiling-xta.7xt):
//   - A turn in progress is safe. An immediate command (`/rename`) runs at
//     once; the rest (`/compact`, `/context`) queue and run when the turn ends.
//   - A draft in the input is safe once stashed: ctrl+s stashes it, and Claude
//     Code restores a stash after every submit, queued ones included.
//   - A stash the user already holds is NOT safe: ctrl+s on an empty input
//     pops it, and the command is appended to it and sent as a prompt.
//   - A dialog is NOT safe: with a permission prompt up, the Enter approves the
//     pending tool call. Pickers and other dialogs replace the input the same way.
//   - A pane in tmux copy mode takes keys as copy-mode commands, not input.
const CLAUDE_PROMPT = /^❯(\s|$)/;
const STASHED = /›\s*stashed$/;

export const REFUSALS: Record<PromptRefusalKind, string> = {
  "in-mode":
    "the Claude Code pane is in tmux copy mode — leave it (q) and click again",
  stashed:
    "Claude Code is holding a stashed prompt (ctrl+s) — restore or send it, then click again",
  draft: "the prompt holds a draft — send or clear it, then click again",
  "no-prompt":
    "Claude Code is not at its prompt (a dialog or picker is open) — close it and click again",
};

export const CLAUDE_PROMPT_DRIVER: PromptDriver = {
  captureFlags: ["-p"],
  stashKey: "C-s",
  detectPrompt: (snapshot) => {
    if (snapshot.inMode) return { kind: "in-mode" };
    const box = inputBoxWith(snapshot, CLAUDE_PROMPT);
    if (box === null) return { kind: "no-prompt" };
    return STASHED.test(box.hint) ? { kind: "stashed" } : { kind: "ready" };
  },
  refusals: REFUSALS,
  preflightRefusal: () => null,
};

export function promptState(
  snapshot: PaneSnapshot,
  driver: PromptDriver = CLAUDE_PROMPT_DRIVER,
): PromptState {
  return driver.detectPrompt(snapshot);
}

export function refusalFor(
  kind: PromptRefusalKind,
  driver: PromptDriver = CLAUDE_PROMPT_DRIVER,
): string {
  return driver.refusals[kind];
}

// Whether Claude Code's input box holds a draft: text after the `❯`, including
// any continuation rows. An empty box draws `❯` and the cursor alone (a
// no-break space, which `\s` matches). A screen with no input box holds no
// draft this can see.
export function draftShown(snapshot: PaneSnapshot): boolean {
  return /^❯\s*\S/u.test(inputBoxWith(snapshot, CLAUDE_PROMPT)?.prompt ?? "");
}

// The spinner row Claude Code draws while a turn runs, in column 0 above its
// input box — a glyph, a verb ending in `…`, then the time it has run.
// Measured on 2.1.289: `✽ Processing… (26s · ↓ 2.0k tokens · thought for 15s)`.
const TURN_RUNNING = /^\S+\s+\S[^…]*…\s+\((\d+[hms]\s*)+/u;

// Whether the pane shows a turn in progress — which a command typed now would
// queue behind (above), and which ending Claude Code would end with it.
export function turnRunning(snapshot: PaneSnapshot): boolean {
  return snapshot.screen.some((line) => TURN_RUNNING.test(line));
}
