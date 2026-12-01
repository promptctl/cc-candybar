import type { LaunchCategory, ContextualLauncher } from "../proc/launcher.js";
import { runTmuxIn, type Commands, type TmuxRun } from "../proc/tmux.js";
import type { TmuxHint } from "../tmux-hint.js";
import { type PaneSnapshot } from "./prompt-screen.js";
import type { SlashLine } from "./slash-line.js";
import type { ClaudeInputEdge, PaneRead, Typed } from "./typing";

const BUFFER = "cc-candybar-slash";

// A pane whose server is gone is a refusal: there is nothing to read or type
// into. Any other failure throws, naming tmux's own words.
async function tmux(
  launcher: ContextualLauncher,
  hint: TmuxHint,
  category: LaunchCategory,
  commands: Commands,
  stdin?: string,
): Promise<Exclude<TmuxRun, { kind: "failed" }>> {
  const run = await runTmuxIn(launcher, hint, category, commands, stdin);
  if (run.kind === "failed") throw new Error(run.reason);
  return run;
}

async function read(
  launcher: ContextualLauncher,
  hint: TmuxHint,
): Promise<PaneRead> {
  const run = await tmux(launcher, hint, "claude-input.read", [
    ["display", "-p", "-t", hint.pane, "#{pane_in_mode}"],
    ["capture-pane", "-p", "-t", hint.pane],
  ]);
  if (run.kind === "gone") return { kind: "refused", reason: run.reason };
  if (run.kind === "rate-limited" || run.kind === "repeat")
    throw new Error(run.reason);
  const [mode = "", ...screen] = run.stdout.split("\n");
  const snapshot: PaneSnapshot = { inMode: mode !== "0", screen };
  return { kind: "screen", snapshot };
}

// [LAW:one-source-of-truth] The one way a line is typed into a pane: it goes
// in as a BRACKETED paste then Enter, in one tmux call. Sent as keys, a long
// line reads as a paste and swallows the Enter after it as a newline; the
// paste's end marker makes the Enter a keystroke whatever the timing. The
// line reaches the buffer over stdin, never as an argument, so no byte of it
// is read by a tmux command parser (a `;`, `#{` or quote in a slash line is
// text, never syntax). ctrl+s is sent ahead of the paste: it stashes a draft (a
// no-op on an empty input) and Claude Code restores it after the submit.
const pasteLineCommands = (pane: string): Commands => [
  ["load-buffer", "-b", BUFFER, "-"],
  ["send-keys", "-t", pane, "C-s"],
  ["paste-buffer", "-p", "-d", "-b", BUFFER, "-t", pane],
  ["send-keys", "-t", pane, "Enter"],
];

async function type(
  launcher: ContextualLauncher,
  hint: TmuxHint,
  line: SlashLine,
): Promise<Typed> {
  const run = await tmux(
    launcher,
    hint,
    "claude-input.type",
    pasteLineCommands(hint.pane),
    line,
  );
  switch (run.kind) {
    case "gone":
      return { kind: "refused", reason: run.reason };
    // A repeat of the click that typed this line moments ago: it is typed.
    case "ok":
    case "repeat":
      return { kind: "typed" };
    // Another line, or another pane's, inside the second: nothing was typed.
    case "rate-limited":
      return {
        kind: "refused",
        reason: `cc-candybar typed a command moments ago — click again in a second (${run.reason})`,
      };
  }
}

export function productionClaudeInputEdge(
  launcher: ContextualLauncher,
): ClaudeInputEdge {
  return {
    read: (hint) => read(launcher, hint),
    type: (hint, line) => type(launcher, hint, line),
  };
}
