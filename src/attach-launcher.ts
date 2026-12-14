// [LAW:one-source-of-truth] The build stages cc-extra's Bun attach launcher
// beside the bundle. Installation and the Claude Code preload use these
// paths to locate the staged files.

import path from "node:path";
import {
  claudeCommandLine,
  type ClaudeCommand,
} from "./claude-command-line.js";

export const ATTACH_DIR = "cc-extra";
export const ATTACH_BUN = "CC_CANDYBAR_BUN";
export const MIN_ATTACH_BUN_VERSION = "1.4.5";
export const SUPERVISOR_BUN_FLAGS = [
  "--cwd=/",
  "--no-env-file",
  "--config=/dev/null",
];
// Stock Claude's Bun startup variables travel past the supervisor in its
// environment. In particular, never put their values on the command line.
export const CHILD_BUN_ENV = "CC_CANDYBAR_CHILD_BUN_ENV";

export interface BunChildStartup {
  cwd: string;
  env: Record<string, string>;
}

export function bunSupervisorOf(bundle: string): string {
  return path.join(path.dirname(bundle), ATTACH_DIR, "bun-supervisor.cjs");
}

// The launcher beside `bundle` (a `dist/index.mjs`).
export function attachLauncherOf(bundle: string): string {
  return path.join(path.dirname(bundle), ATTACH_DIR, "src", "bun-attach.js");
}

// cc-extra's reader of the module graph a Bun-compiled Claude Code embeds,
// beside `launcher`: the launcher's own self-check, run as a CLI.
export function moduleGraphReaderOf(launcher: string): string {
  return path.join(path.dirname(launcher), "bun-graph.js");
}

// The preload that starts Claude Code under the launcher from one variable
// (src/attach-preload.ts), built beside the bundle (tsdown.config.ts) and
// staged beside it (src/install/index.ts).
export const ATTACH_PRELOAD = "attach-preload.cjs";

export function attachPreloadOf(bundle: string): string {
  return path.join(path.dirname(bundle), ATTACH_PRELOAD);
}

// The variable that carries the preload into a Bun-compiled Claude Code.
export const PRELOAD_VARIABLE = "BUN_OPTIONS";

// The variable the attach launcher sets, from inside the Claude Code it
// attaches and before releasing it, to that process's own pid (cc-extra's
// ATTACHED_PID_VARIABLE, vendor/cc-extra/src/bun-attach.js). Claude Code's
// statusline command inherits it, so the session's reported environment says
// its Claude Code runs attached. A stock Claude Code started from inside the
// session inherits it too, so it counts only beside the parent pid it names.
export const ATTACHED_PID_VARIABLE = "CC_EXTRA_ATTACHED_PID";

// One word of BUN_OPTIONS as Bun reads it (`text`: words split on unescaped
// whitespace, a backslash taking the next character as it is — measured:
// `--preload /a\ b/x.js` loads `/a b/x.js`; quotes are not read) beside the
// bytes it was read from (`raw`: `--preload=` keeps the backslash, measured,
// so that form's value is its raw bytes).
export interface BunWord {
  readonly text: string;
  readonly raw: string;
}

// A word is a run of anything but whitespace, where a backslash takes the
// character after it, whitespace included, as itself.
export const bunWords = (options: string): BunWord[] =>
  Array.from(options.matchAll(/(?:\\[\s\S]|\S)+/g), ([raw]) => ({
    text: raw.replace(/\\([\s\S])/g, "$1"),
    raw,
  }));

// `command` started under the launcher with `preload`: BUN_OPTIONS set to
// `--preload <preload>` on it — `BUN_OPTIONS='--preload <preload>' claude`.
// A space or backslash in the path is escaped for Bun as `bunWords` reads it,
// and the whole value then quoted for the shell.
export function preloadOption(preload: string): string {
  return `--preload ${preload.replace(/[\\\s]/g, "\\$&")}`;
}

export function attachCommandLine(
  preload: string,
  command: ClaudeCommand,
): string {
  return claudeCommandLine({
    ...command,
    env: [...command.env, [PRELOAD_VARIABLE, preloadOption(preload)]],
  });
}
