// Claude Code's restart under the attach launcher, as facts its definition
// states (src/agents/claude-code.ts).
import { slashLine } from "../claude-input/slash-line.js";
import type { AgentRelaunch, CarriedFlag, FlagArity } from "./types.js";

const keep = (arity: FlagArity): CarriedFlag => ({ arity, carry: "keep" });
const drop = (arity: FlagArity): CarriedFlag => ({ arity, carry: "drop" });
const refuse = (arity: FlagArity): CarriedFlag => ({ arity, carry: "refuse" });

// [LAW:one-source-of-truth] Every option `claude --help` lists on 2.1.346,
// each spelling a row. A restart keeps the runtime options; one-shot actions
// and the previous choice of conversation have already taken effect.
const FLAGS: ReadonlyMap<string, CarriedFlag> = new Map(
  Object.entries({
    // The session's place supplies its added directories.
    "--add-dir": drop("variadic"),
    "--agent": keep("one"),
    "--agents": keep("one"),
    // Lets a resume continue another account's session, and works only
    // with `--print`, which a restart drops.
    "--allow-account-switch": drop("none"),
    "--allow-dangerously-skip-permissions": keep("none"),
    "--allowedTools": keep("variadic"),
    "--allowed-tools": keep("variadic"),
    "--append-system-prompt": keep("one"),
    "--autocompact": keep("one"),
    "--ax-screen-reader": keep("none"),
    "--bg": drop("none"),
    "--background": drop("none"),
    "--bare": keep("none"),
    "--betas": keep("variadic"),
    "--brief": keep("none"),
    "--chrome": keep("none"),
    "--cloud": drop("optional"),
    "-c": drop("none"),
    "--continue": drop("none"),
    "--dangerously-skip-permissions": keep("none"),
    "-d": keep("optional"),
    "--debug": keep("optional"),
    "--debug-file": keep("one"),
    "--desktop": drop("none"),
    "--disable-slash-commands": refuse("none"),
    "--disallowedTools": keep("variadic"),
    "--disallowed-tools": keep("variadic"),
    "--effort": keep("one"),
    "--environment": drop("one"),
    "--exclude-dynamic-system-prompt-sections": keep("none"),
    "--fallback-model": keep("one"),
    "--file": drop("variadic"),
    "--fork-session": drop("none"),
    "--forward-subagent-text": keep("none"),
    "--from-pr": drop("optional"),
    "-h": drop("none"),
    "--help": drop("none"),
    "--ide": keep("none"),
    "--include-hook-events": keep("none"),
    "--include-partial-messages": keep("none"),
    "--input-format": keep("one"),
    "--json-schema": keep("one"),
    "--max-budget-usd": keep("one"),
    "--mcp-config": keep("variadic"),
    "--model": keep("one"),
    "-n": keep("one"),
    "--name": keep("one"),
    "--no-chrome": keep("none"),
    "--no-session-persistence": refuse("none"),
    "--output-format": keep("one"),
    "--permission-mode": keep("one"),
    "--permission-prompts": keep("one"),
    "--plugin-dir": keep("one"),
    "--plugin-url": keep("one"),
    "-p": drop("none"),
    "--print": drop("none"),
    "--prompt-suggestions": keep("optional"),
    "--remote-control": keep("optional"),
    "--remote-control-session-name-prefix": keep("one"),
    "--replay-user-messages": keep("none"),
    "--restricted": keep("none"),
    "-r": drop("optional"),
    "--resume": drop("optional"),
    "--safe-mode": keep("none"),
    "--session-id": drop("one"),
    "--setting-sources": keep("one"),
    "--settings": keep("one"),
    "--strict-mcp-config": keep("none"),
    "--system-prompt": keep("one"),
    "--system-prompt-snapshot": keep("one"),
    "--teleport": drop("optional"),
    // `--worktree` makes a directory Claude Code removes as it exits, and
    // `--tmux` a tmux session for it; a session without persistence or slash
    // commands cannot be saved or ended by `/exit`.
    "--tmux": refuse("none"),
    "--tools": keep("variadic"),
    "--verbose": keep("none"),
    "-v": drop("none"),
    "--version": drop("none"),
    "-w": refuse("optional"),
    "--worktree": refuse("optional"),
  }),
);

// Claude Code is a Bun executable: Bun reads a preload from BUN_OPTIONS. A
// process it spawns inherits BUN_BE_BUN (which makes the binary plain Bun)
// and marks its children. CLAUDE_CODE_CHILD_SESSION disables transcript
// saving on the resumed conversation if carried from the statusline. `--worktree` sessions live under
// `.claude/worktrees/`.
export const CLAUDE_RELAUNCH: AgentRelaunch = {
  preloadVariable: "BUN_OPTIONS",
  carriedFlags: FLAGS,
  versionProbe: {
    args: ["--print", "--version"],
    answer: /^\d+\.\d+\.\d+.*Claude Code/m,
  },
  strippedVariables: ["BUN_BE_BUN", "CLAUDECODE", "CLAUDE_CODE_CHILD_SESSION"],
  exitLine: slashLine("/exit"),
  managedDirMarker: "/.claude/worktrees/",
};
