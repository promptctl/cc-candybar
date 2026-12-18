// [LAW:dataflow-not-control-flow] Agent-blind tmux prompt I/O edge: the one
// agent-specific detail, the stash key, is the passed `PromptDriver`'s.

import type { LaunchCategory, ContextualLauncher } from "../proc/launcher.js";
import {
  runTmuxIn,
  type Command,
  type Commands,
  type TmuxRun,
} from "../proc/tmux.js";
import type { TmuxHint } from "../tmux-hint.js";
import {
  stripSgr,
  type PaneSnapshot,
  type PromptDriver,
} from "./prompt-screen.js";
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
  // [LAW:dataflow-not-control-flow] Every pane is captured with its SGR,
  // since an agent may tell its placeholder from typed text only by colour;
  // the plain screen is the same lines stripped.
  const captureArgs: Command = ["capture-pane", "-p", "-e", "-t", hint.pane];
  const run = await tmux(launcher, hint, "claude-input.read", [
    ["display", "-p", "-t", hint.pane, "#{pane_in_mode}"],
    captureArgs,
  ]);
  if (run.kind === "gone") return { kind: "refused", reason: run.reason };
  if (run.kind === "rate-limited") throw new Error(run.reason);
  const [mode = "", ...rawLines] = run.stdout.split("\n");
  const snapshot: PaneSnapshot = {
    inMode: mode !== "0",
    screen: rawLines.map(stripSgr),
    styledScreen: rawLines,
  };
  return { kind: "screen", snapshot };
}

// [LAW:one-source-of-truth] The one way a line is typed into an agent's
// prompt in a pane: it goes
// in as a BRACKETED paste then Enter, in one tmux call. Sent as keys, a long
// line reads as a paste and swallows the Enter after it as a newline; the
// paste's end marker makes the Enter a keystroke whatever the timing. The
// line reaches the buffer over stdin, never as an argument, so no byte of it
// is read by a tmux command parser (a `;`, `#{` or quote in a slash line is
// text, never syntax). An agent with a stash key gets it ahead of the paste:
// it stashes a draft (a no-op on an empty input) and the agent restores it
// after the submit (Claude Code's ctrl+s).
const pasteLineCommands = (pane: string, driver: PromptDriver): Commands => [
  ["load-buffer", "-b", BUFFER, "-"],
  ...(driver.stashKey === null
    ? []
    : ([["send-keys", "-t", pane, driver.stashKey]] as const)),
  ["paste-buffer", "-p", "-d", "-b", BUFFER, "-t", pane],
  ["send-keys", "-t", pane, "Enter"],
];

async function type(
  launcher: ContextualLauncher,
  hint: TmuxHint,
  line: SlashLine,
  driver: PromptDriver,
): Promise<Typed> {
  const run = await tmux(
    launcher,
    hint,
    "claude-input.type",
    pasteLineCommands(hint.pane, driver),
    line,
  );
  if (run.kind === "gone") return { kind: "refused", reason: run.reason };
  // A click the rate limit refused repeats the one that typed this line.
  return { kind: "typed" };
}

export function productionClaudeInputEdge(
  launcher: ContextualLauncher,
): ClaudeInputEdge {
  return {
    read: (hint) => read(launcher, hint),
    type: (hint, line, driver) => type(launcher, hint, line, driver),
  };
}
