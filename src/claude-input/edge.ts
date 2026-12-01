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
  if (run.kind === "rate-limited") throw new Error(run.reason);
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
// text, never syntax). `before` are keys sent ahead of the paste.
export function pasteLineCommands(
  pane: string,
  buffer: string,
  before: readonly string[],
): Commands {
  return [
    ["load-buffer", "-b", buffer, "-"],
    ...(before.length === 0
      ? []
      : ([["send-keys", "-t", pane, ...before]] as const)),
    ["paste-buffer", "-p", "-d", "-b", buffer, "-t", pane],
    ["send-keys", "-t", pane, "Enter"],
  ];
}

// ctrl+s stashes a draft (a no-op on an empty input) and Claude Code restores
// it after the submit.
async function type(
  launcher: ContextualLauncher,
  hint: TmuxHint,
  line: SlashLine,
): Promise<Typed> {
  const run = await tmux(
    launcher,
    hint,
    "claude-input.type",
    pasteLineCommands(hint.pane, BUFFER, ["C-s"]),
    line,
  );
  if (run.kind === "gone") return { kind: "refused", reason: run.reason };
  return run.kind === "ok"
    ? { kind: "typed" }
    : {
        kind: "refused",
        reason: `cc-candybar typed a command moments ago — click again in a second (${run.reason})`,
      };
}

export function productionClaudeInputEdge(
  launcher: ContextualLauncher,
): ClaudeInputEdge {
  return {
    read: (hint) => read(launcher, hint),
    type: (hint, line) => type(launcher, hint, line),
  };
}
