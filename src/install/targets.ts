// [LAW:locality-or-seam] What install does for each coding agent whose
// statusline it configures: one target per agent that installs, named by its
// agent's definition. The targets read and write files, so they live with the
// installer rather than in the definitions, which a renderer bundle carries.

import fs from "node:fs";
import path from "node:path";
import {
  isJsonObject,
  type ClaudeSettingsFiles,
  type JsonObject,
} from "../claude-settings.js";
import {
  namesCommand,
  parseClaudeSettings,
  parseStatusLine,
  readClaudeSettingsText,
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
  type Path,
} from "../config/json5-edit.js";
import { PACKAGE_NAME } from "./currency.js";
import { shellWord, singleQuoted } from "../shell-word.js";
import { ANTIGRAVITY_AGENT_DEF } from "../agents/antigravity.js";
import { CLAUDE_CODE_AGENT } from "../agents/claude-code.js";
import { MUSE_AGENT_DEF } from "../agents/muse.js";
import type { RegisteredAgentId } from "../agents/registry.js";
import { MUSE_HOOK } from "./muse-plugin.js";
import type { AgentHook } from "./hook.js";
import type { AgentDefinition } from "../agents/types.js";
import type { RecordWorld } from "./world.js";

export interface InstallTarget {
  readonly agent: AgentDefinition;
  // The flag that configures this agent alone, or null for the agent every
  // install configures.
  readonly flag: string | null;
  // The settings file install writes the statusline command into.
  readonly settingsFile: string;
  // The directory whose presence says the agent is on this machine, so an
  // install without a flag configures it and a deploy asks its statusline;
  // null for the agent every install configures.
  readonly requires: string | null;
  settingsLabel(file: string): string;
  // [LAW:parse-dont-validate] The agent's own reading of one of its settings
  // documents: what it says of the statusline, and the `env` its command
  // runs with.
  level(file: string, document: JsonObject): SettingsLevel;
  // The statusline every session of the agent runs, given what its settings
  // file says (as it stands, or as an install will leave it; null when there
  // is no file).
  sessionStatusLine(own: SettingsLevel | null): SessionStatusLine;
}

// [LAW:types-are-the-program] What install does to one target's settings file,
// decided from the one read of it before anything changes: the bytes it read,
// whether it sets the command or keeps the person's setting, and what the file
// then says of the statusline.
export interface SettingsPlan {
  readonly was: string | null;
  readonly leaves: SettingsLevel;
  readonly change:
    | { readonly kind: "set"; readonly command: string; readonly text: string }
    // `setting` says what was kept, for the report.
    | { readonly kind: "kept"; readonly setting: string };
}

// One value spliced at one key path of settings.json.
type SettingsEdit = readonly [keyPath: Path, value: unknown];

// The statusline a target's sessions run now, from its settings file as it
// stands.
export function currentStatusLine(target: InstallTarget): SessionStatusLine {
  const file = target.settingsFile;
  const text = readClaudeSettingsText(file);
  return target.sessionStatusLine(
    text === null
      ? null
      : target.level(file, parseClaudeSettings(file, text).document),
  );
}

// [LAW:one-source-of-truth] The command install writes is the staged entry
// alone. The config file holds the renderer settings. Install adopts the staged
// entry in any spelling a version of install used (a version whose quoter
// left fewer characters bare wrote the path quoted where shellWord leaves it
// bare), or the legacy `pnpm dlx` form with a package version and no arguments.
// Any other command is the person's, the entry with words of theirs after it
// included, and is kept unless `--force`; so is a statusline they switched off.
export function planSettings(
  target: InstallTarget,
  text: string | null,
  binPath: string,
  force: boolean,
): SettingsPlan {
  const file = target.settingsFile;
  const settings = parseClaudeSettings(file, text);
  try {
    parseDocument(settings.edited);
  } catch (error) {
    if (!(error instanceof Json5EditError)) throw error;
    throw new Error(`cannot edit ${file}: ${error.reason}`);
  }
  const level = target.level(file, settings.document);
  const { statusLine } = level;
  const existing = statusLine?.command ?? null;
  const ours =
    !namesCommand(existing) ||
    (existing.startsWith(`pnpm dlx ${PACKAGE_NAME}@`) &&
      /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(
        existing.slice(`pnpm dlx ${PACKAGE_NAME}@`.length),
      )) ||
    [binPath, shellWord(binPath), singleQuoted(binPath)].includes(existing);
  const theirs =
    statusLine?.off === true
      ? "the statusline switched off (statusLine: false)"
      : ours
        ? null
        : "the custom statusline command";
  if (theirs !== null && !force)
    return {
      was: text,
      leaves: level,
      change: { kind: "kept", setting: theirs },
    };

  // [LAW:one-source-of-truth] Splices, not a rewrite, so every byte install
  // does not own survives: a statusLine object is amended, so its other keys
  // (a `refreshInterval` the person set) survive an upgrade. A statusLine
  // that is no object (Antigravity CLI's switch) is replaced whole.
  const command = shellWord(binPath);
  const edits: readonly SettingsEdit[] = isJsonObject(
    settings.document.statusLine,
  )
    ? [
        [["statusLine", "type"], "command"],
        [["statusLine", "command"], command],
      ]
    : [[["statusLine"], { type: "command", command }]];
  try {
    return {
      was: text,
      leaves: { ...level, statusLine: { command, off: false } },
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
    throw new Error(`cannot edit ${file}: ${e.reason}`);
  }
}

// Claude Code reads its statusline from managed settings over the user's own
// file, and is configured by every install.
export function claudeInstallTarget(files: ClaudeSettingsFiles): InstallTarget {
  return {
    agent: CLAUDE_CODE_AGENT,
    flag: null,
    settingsFile: files.userFile,
    requires: null,
    settingsLabel: (file) =>
      file === files.userFile ? "User settings" : "Managed settings",
    level: settingsLevel,
    sessionStatusLine: (own) =>
      sessionStatusLine(files, own === null ? [] : [own]),
  };
}

// Antigravity CLI reads its statusline from its one settings file, where a
// boolean `statusLine` switches its own statusline on or off. `true` sets no
// command, so install configures it; `false` is the person's and is kept.
export function antigravityInstallTarget(settingsFile: string): InstallTarget {
  return {
    agent: ANTIGRAVITY_AGENT_DEF,
    flag: "--antigravity",
    settingsFile,
    requires: path.dirname(settingsFile),
    settingsLabel: () => "Antigravity settings",
    level: (file, document) => ({
      file,
      statusLine:
        document.statusLine === false
          ? { command: null, off: true }
          : document.statusLine === true
            ? null
            : parseStatusLine(file, document),
      env: {},
    }),
    sessionStatusLine: (own) => {
      const statusLine = own === null ? null : own.statusLine;
      if (statusLine === null)
        return { kind: "unset", searched: [settingsFile] };
      const { command } = statusLine;
      return namesCommand(command)
        ? { kind: "command", command, from: settingsFile, env: {} }
        : { kind: "no-command", from: settingsFile };
    },
  };
}

// [LAW:types-are-the-program] What install does for each registered agent:
// the statusline target it configures, or null for an agent that draws no
// statusline; and the hook it gives the agent to start the feeder candybar
// ships for it, or null for an agent whose client is its own child. Keyed by
// the registered ids, so the compiler asks for every agent's row and refuses
// one for an agent that is not registered. Written in the order their
// statuslines are asked: the first that names a bundle records it.
const AGENT_INSTALLS: {
  readonly [Id in RegisteredAgentId]: {
    readonly statusline: ((world: RecordWorld) => InstallTarget) | null;
    readonly hook: AgentHook | null;
  };
} = {
  [CLAUDE_CODE_AGENT.id]: {
    statusline: (world) => claudeInstallTarget(world.claudeSettings),
    hook: null,
  },
  [ANTIGRAVITY_AGENT_DEF.id]: {
    statusline: (world) => antigravityInstallTarget(world.antigravitySettings),
    hook: null,
  },
  [MUSE_AGENT_DEF.id]: { statusline: null, hook: MUSE_HOOK },
};

export function installTargetsFor(
  world: RecordWorld,
): readonly InstallTarget[] {
  return Object.values(AGENT_INSTALLS).flatMap(({ statusline }) =>
    statusline === null ? [] : [statusline(world)],
  );
}

// Each agent's hook.
export const INSTALL_HOOKS: readonly AgentHook[] = Object.values(
  AGENT_INSTALLS,
).flatMap(({ hook }) => (hook === null ? [] : [hook]));

// [LAW:effects-at-boundaries] The targets on this machine, asked of the disk
// where install acts on them.
export function presentTargets(
  targets: readonly InstallTarget[],
): readonly InstallTarget[] {
  return targets.filter(
    (target) => target.requires === null || fs.existsSync(target.requires),
  );
}
