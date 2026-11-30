import type { LaunchCategory, ContextualLauncher } from "../proc/launcher.js";
import { runTmuxIn, type Command, type TmuxRun } from "../proc/tmux.js";
import type { TmuxHint } from "../tmux-hint.js";
import { type PaneSnapshot } from "./prompt-screen.js";
import type { SlashLine } from "./slash-line.js";
import type { ClaudeInputEdge, PaneRead, Typed } from "./typing";

const BUFFER = "cc-candybar-slash";

// A pane gone with its server, which the runner tells from every other
// failure, is a refusal: there is nothing to read or type into. Any other
// failure throws, naming tmux's own words.
type Ran =
  | Exclude<TmuxRun, { kind: "failed" }>
  | { readonly kind: "gone"; readonly reason: string };

async function tmux(
  launcher: ContextualLauncher,
  hint: TmuxHint,
  category: LaunchCategory,
  commands: readonly Command[],
  stdin?: string,
): Promise<Ran> {
  const run = await runTmuxIn(launcher, hint, category, commands, { stdin });
  if (run.kind !== "failed") return run;
  if (run.serverGone) return { kind: "gone", reason: run.reason };
  throw new Error(run.reason);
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
// line reaches the buffer over stdin, never as an argument: tmux reads an
// argument ending in `;` as a command separator and drops it, so
// `/compact keep the api;` would be typed without its last character.
// `before` are keys sent ahead of the paste.
export function pasteLineCommands(
  pane: string,
  buffer: string,
  before: readonly string[],
): Command[] {
  return [
    ["load-buffer", "-b", buffer, "-"],
    ...(before.length === 0 ? [] : [["send-keys", "-t", pane, ...before]]),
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
