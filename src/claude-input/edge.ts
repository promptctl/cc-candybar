// [LAW:dataflow-not-control-flow] Agent-blind tmux prompt I/O edge. Every
// agent-specific detail (capture flags, optional stash key) is read from the
// passed `PromptDriver` with zero agent-name conditionals.

import type { LaunchCategory, ContextualLauncher } from "../proc/launcher.js";
import {
  runTmuxIn,
  type Command,
  type Commands,
  type TmuxRun,
} from "../proc/tmux.js";
import type { TmuxHint } from "../tmux-hint.js";
import {
  CLAUDE_PROMPT_DRIVER,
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
  driver: PromptDriver = CLAUDE_PROMPT_DRIVER,
): Promise<PaneRead> {
  const captureArgs: Command = [
    "capture-pane",
    ...driver.captureFlags,
    "-t",
    hint.pane,
  ];
  const run = await tmux(launcher, hint, "claude-input.read", [
    ["display", "-p", "-t", hint.pane, "#{pane_in_mode}"],
    captureArgs,
  ]);
  if (run.kind === "gone") return { kind: "refused", reason: run.reason };
  if (run.kind === "rate-limited") throw new Error(run.reason);
  const [mode = "", ...rawLines] = run.stdout.split("\n");
  const styled = driver.captureFlags.includes("-e");
  const snapshot: PaneSnapshot = styled
    ? {
        inMode: mode !== "0",
        screen: rawLines.map(stripSgr),
        styledScreen: rawLines,
      }
    : { inMode: mode !== "0", screen: rawLines };
  return { kind: "screen", snapshot };
}

// [LAW:one-source-of-truth] The one way a line is typed into a pane: it goes
// in as a BRACKETED paste then Enter, in one tmux call, optionally preceded by
// the driver's stash key when non-null.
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
  driver: PromptDriver = CLAUDE_PROMPT_DRIVER,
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
    read: (hint, driver) => read(launcher, hint, driver),
    type: (hint, line, driver) => type(launcher, hint, line, driver),
  };
}
