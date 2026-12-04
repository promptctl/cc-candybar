import path from "node:path";
import { shellWord } from "../shell-word.js";
import { readTextIfPresent } from "../utils/regular-text.js";
import type { InstallChanges } from "./changes.js";

const OWNER = "<!-- Installed by cc-candybar -->";

// [LAW:one-source-of-truth] The skill calls the staged executable chosen by this
// installation. The daemon supplies the choices and the live session's state.
function skillText(entry: string): string {
  const cli = shellWord(entry);
  return `---
name: candybar
description: Choose how Candybar displays this Claude Code session's statusline, including over plain SSH. Use for renderer selection and /candybar renderer.
---

${OWNER}

Open the renderer picker for this Claude Code session. The session ID supplied by Claude is \`\${CLAUDE_SESSION_ID}\`. Use that exact ID in both commands below. If it is empty or is still a placeholder, explain that the active session ID is unavailable and stop.

For an explicit request to run the theme, end-cap, or preset setup wizard, use the existing \`/cc-candybar:candybar\` plugin command when available. For renderer selection, including a bare invocation of this skill:

1. Run \`${cli} renderer-choice '\${CLAUDE_SESSION_ID}'\` with Bash. Its JSON lists the four renderers, their current settings, and any session-specific restrictions. On an error, show the diagnostic and stop.
2. Use AskUserQuestion to present one single-select question with all four labels. Include each option’s description, current selection, and any reason it is unavailable. A cancelled question ends here. If a free-text answer does not identify a choice, ask which display they meant. If the user chooses an unavailable renderer, explain its requirement and leave their current settings in place.
3. For the chosen available option, run the same command with its returned choice ID as the last argument. Use only an ID from the list. Report the command's result. B needs the attach launcher for animation. If the user needs to resume with it, get the launch command from \`${cli} --help\` and append \`--resume '\${CLAUDE_SESSION_ID}'\` for this session.

A choice applies only to this session. Keep its config files and shell profile untouched.
`;
}

export function installRendererSkill(
  changes: InstallChanges,
  settings: string,
  entry: string,
): void {
  const file = path.join(
    path.dirname(settings),
    "skills",
    "candybar",
    "SKILL.md",
  );
  const previous = readTextIfPresent(file);
  if (previous !== null && !previous.split("\n").includes(OWNER)) {
    throw new Error(
      `Cannot install /candybar: ${file} already contains a different skill. Move or rename it before running install again.`,
    );
  }
  changes.writeText(file, previous, skillText(entry));
}
