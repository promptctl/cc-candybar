// [LAW:locality-or-seam][LAW:dataflow-not-control-flow] Pluggable CLI
// installation targets. Claude Code and Antigravity CLI (and any future CLI
// host with a settings file) each implement `InstallTarget` so `install()` and
// `recordIfInstall()` operate over a uniform list with zero agent conditionals.

import fs from "node:fs";
import path from "node:path";
import type { ClaudeSettingsFiles } from "../claude-settings.js";
import {
  namesCommand,
  parseAntigravityStatusLine,
  parseClaudeSettings,
  readAntigravityStatusLine,
  readClaudeSettingsText,
  readSessionStatusLine,
  sessionStatusLine,
  settingsLevel,
  type SessionStatusLine,
  type SettingsLevel,
} from "../claude-settings-read.js";
import {
  JSON_DIALECT,
  Json5EditError,
  parseDocument,
  setValue,
} from "../config/json5-edit.js";
import { PACKAGE_NAME } from "./currency.js";
import { shellWord, singleQuoted } from "../shell-word.js";
import {
  ANTIGRAVITY_AGENT,
  antigravityAppDataDir,
  antigravitySettingsPath,
} from "../agents/antigravity.js";
import { CLAUDE_CODE_AGENT_ID } from "../agents/claude-code.js";
import type { RecordWorld } from "./world.js";

// [LAW:types-are-the-program] What install does to one target's settings file,
// decided from the one read of it before anything changes.
export interface SettingsPlan {
  readonly was: string | null;
  readonly leaves: SettingsLevel;
  readonly change:
    | { readonly kind: "set"; readonly command: string; readonly text: string }
    | { readonly kind: "kept"; readonly command: string };
}

// One value spliced at one key path of settings.json.
type SettingsEdit = readonly [keyPath: readonly string[], value: unknown];

// [LAW:one-source-of-truth] The command install writes is the staged entry
// alone. Install adopts the staged entry in any spelling a version of install
// used, or the legacy `pnpm dlx` form with a package version and no arguments.
// Any other command is the user's and is kept unless `--force`.
export function planSettings(
  settingsPath: string,
  text: string | null,
  binPath: string,
  force: boolean,
  allowBooleanStatusLine = false,
): SettingsPlan {
  const settings = parseClaudeSettings(settingsPath, text);
  try {
    parseDocument(settings.edited);
  } catch (error) {
    if (!(error instanceof Json5EditError)) throw error;
    throw new Error(`cannot edit ${settingsPath}: ${error.reason}`);
  }
  const level: SettingsLevel = allowBooleanStatusLine
    ? {
        file: settingsPath,
        statusLine: parseAntigravityStatusLine(settingsPath, settings.document),
        env: {},
      }
    : settingsLevel(settingsPath, settings.document);
  const { statusLine } = level;
  const existing = statusLine?.command ?? null;
  const ours =
    !namesCommand(existing) ||
    (existing.startsWith(`pnpm dlx ${PACKAGE_NAME}@`) &&
      /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(
        existing.slice(`pnpm dlx ${PACKAGE_NAME}@`.length),
      )) ||
    [binPath, shellWord(binPath), singleQuoted(binPath)].includes(existing);
  if (!ours && !force)
    return {
      was: text,
      leaves: level,
      change: { kind: "kept", command: existing },
    };

  // [LAW:one-source-of-truth] Splices, not a rewrite, so every byte install
  // does not own survives.
  const command = shellWord(binPath);
  const edits: readonly SettingsEdit[] =
    statusLine === null
      ? [[["statusLine"], { type: "command", command }]]
      : [
          [["statusLine", "type"], "command"],
          [["statusLine", "command"], command],
        ];
  try {
    return {
      was: text,
      leaves: { ...level, statusLine: { command } },
      change: {
        kind: "set",
        command,
        text: edits.reduce(
          (edited, [keyPath, value]) =>
            setValue(
              edited,
              keyPath,
              JSON.stringify(value, null, 2),
              JSON_DIALECT,
            ),
          settings.edited,
        ),
      },
    };
  } catch (e) {
    // [LAW:no-silent-failure] JSON reads a duplicate key as its last one; the
    // splicer refuses a document whose meaning is ambiguous.
    if (!(e instanceof Json5EditError)) throw e;
    throw new Error(`cannot edit ${settingsPath}: ${e.reason}`);
  }
}

export interface InstallTarget {
  readonly id: string;
  // Optional standalone CLI flag (e.g. `"--antigravity"`).
  readonly flag?: string;
  readonly displayName: string;
  readonly settingsPath: string;
  // Secondary targets print a confirmation line when auto-configured beside
  // the primary target.
  readonly announceOnAutoConfigure: boolean;
  settingsLabel(file: string): string;
  shouldAutoConfigure(): boolean;
  plan(binPath: string, force: boolean): SettingsPlan;
  effectiveStatusLine(planned: SettingsPlan): SessionStatusLine;
  readCurrentStatusLine(): SessionStatusLine | null;
}

export function claudeInstallTarget(
  claudeSettings: ClaudeSettingsFiles,
): InstallTarget {
  const { userFile } = claudeSettings;
  return {
    id: CLAUDE_CODE_AGENT_ID,
    displayName: "Claude Code",
    settingsPath: userFile,
    announceOnAutoConfigure: false,
    settingsLabel: (file) =>
      file === userFile ? "User settings" : "Managed settings",
    shouldAutoConfigure: () => true,
    plan: (binPath, force) =>
      planSettings(
        userFile,
        readClaudeSettingsText(userFile),
        binPath,
        force,
        false,
      ),
    effectiveStatusLine: (planned) =>
      sessionStatusLine(claudeSettings, [planned.leaves]),
    readCurrentStatusLine: () => readSessionStatusLine(claudeSettings),
  };
}

export function antigravityInstallTarget(settingsPath: string): InstallTarget {
  return {
    id: ANTIGRAVITY_AGENT,
    flag: "--antigravity",
    displayName: "Antigravity CLI",
    settingsPath,
    announceOnAutoConfigure: true,
    settingsLabel: () => "Antigravity settings",
    shouldAutoConfigure: () => fs.existsSync(path.dirname(settingsPath)),
    plan: (binPath, force) =>
      planSettings(
        settingsPath,
        readClaudeSettingsText(settingsPath),
        binPath,
        force,
        true,
      ),
    effectiveStatusLine: (planned) => {
      const command = planned.leaves.statusLine?.command ?? null;
      return namesCommand(command)
        ? { kind: "command", command, from: settingsPath, env: {} }
        : { kind: "no-command", from: settingsPath };
    },
    readCurrentStatusLine: () => readAntigravityStatusLine(settingsPath),
  };
}

// [LAW:one-source-of-truth] Assemble the ordered list of install targets for
// the given world. Claude Code is always present; Antigravity CLI is included
// whenever its settings path is supplied on the world (or synthesized when
// explicitly requested by flag).
export function installTargetsFor(
  world: RecordWorld,
  includeOptionalDefaults = false,
): readonly InstallTarget[] {
  const targets: InstallTarget[] = [claudeInstallTarget(world.claudeSettings)];
  const agyPath =
    world.antigravitySettings ??
    (includeOptionalDefaults
      ? antigravitySettingsPath(
          antigravityAppDataDir(undefined, world.host.home),
        )
      : undefined);
  if (agyPath !== undefined) targets.push(antigravityInstallTarget(agyPath));
  return targets;
}

export function targetDisplayFor(
  targets: readonly InstallTarget[],
  file: string,
): { readonly hostName: string; readonly settingsLabel: string } {
  const matched = targets.find((target) => target.settingsPath === file);
  if (matched !== undefined) {
    return {
      hostName: matched.displayName,
      settingsLabel: matched.settingsLabel(file),
    };
  }
  const primary = targets[0]!;
  return {
    hostName: primary.displayName,
    settingsLabel: primary.settingsLabel(file),
  };
}
