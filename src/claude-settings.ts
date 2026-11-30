import path from "path-browserify";
import { resolveFrom } from "./utils/user-path.js";

// [LAW:one-source-of-truth] The variable that moves Claude Code's
// configuration directory. Mirrored by the Rust client
// (rust-client/src/main.rs, CLAUDE_CONFIG_DIR_ENV) and diffed by
// scripts/check-protocol.mjs, which anchors on the declaration below — keep it
// a named const holding a string literal, or repoint the CHECKS row in the
// same commit.
export const CLAUDE_CONFIG_DIR_ENV = "CLAUDE_CONFIG_DIR";

// [LAW:single-enforcer] Only the statusline CLIENT can observe this: Claude
// Code spawns it with Claude Code's exact environment and working directory,
// while the daemon is detached and one-per-user, its env and cwd answering for
// whichever session spawned it. So the client resolves the directory — the
// variable's first entry, made absolute against the client's own cwd — and
// reports it
// as the `claudeConfigDir` hint, exactly the move `configEnv` made
// (brandon-config-5g8). Mirrored by the Rust client
// (detect_claude_config_dir). Total over the environment: unset or empty is
// `undefined`, the default directory.
export function detectClaudeConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): string | undefined {
  const first = (env[CLAUDE_CONFIG_DIR_ENV] ?? "").split(",")[0]!.trim();
  return first === "" ? undefined : resolveFrom(cwd, first);
}

// Claude Code's configuration directory: the one a client detected, else the
// default, ~/.claude.
export function claudeConfigDir(
  detected: string | undefined,
  home: string,
): string {
  return detected ?? path.join(home, ".claude");
}

// [LAW:one-source-of-truth] The settings file read by the bar and edited by install.
export function claudeSettingsPath(configDir: string): string {
  return path.join(configDir, "settings.json");
}

// Where an administrator's managed settings live
// (code.claude.com/docs/en/managed-settings): fixed system paths, which
// CLAUDE_CONFIG_DIR does not move.
export function claudeManagedSettingsDir(platform: NodeJS.Platform): string {
  switch (platform) {
    case "darwin":
      return "/Library/Application Support/ClaudeCode";
    case "linux":
      return "/etc/claude-code";
    default:
      // [LAW:no-silent-failure] cc-candybar runs on macOS and Linux. A guessed
      // directory elsewhere would read no managed settings, unseen.
      throw new Error(
        `Claude Code's managed settings directory is not known on ${platform}`,
      );
  }
}

// The settings files that apply to every session of a user: the managed
// directory and the user's own file. A project's files apply to that
// project's sessions alone.
export interface ClaudeSettingsFiles {
  readonly managedDir: string;
  readonly userFile: string;
}

// The settings files of the Claude Code a user starts from a shell with `env`
// in `cwd`: a command run from that shell reads the same CLAUDE_CONFIG_DIR.
export function claudeSettingsFiles(
  user: {
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly home: string;
  },
  platform: NodeJS.Platform,
  cwd: string,
): ClaudeSettingsFiles {
  return {
    managedDir: claudeManagedSettingsDir(platform),
    userFile: claudeSettingsPath(
      claudeConfigDir(detectClaudeConfigDir(user.env, cwd), user.home),
    ),
  };
}

// [LAW:parse-dont-validate] A JSON object as a parse finds it: each member is
// whatever the text holds there until the reader of that key parses it.
export interface JsonObject {
  readonly [key: string]: unknown;
}

// A JSON object — the shape the document and each of its sections (`env`,
// `statusLine`) must have for a key to be read or spliced inside it.
export const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);
