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
import { PACKAGE_VERSION } from "../version.js";
import {
  feederPlace,
  recordText,
  recordedEnvironment,
} from "../feeder/place.js";
import { ANTIGRAVITY_AGENT_DEF } from "../agents/antigravity.js";
import { CLAUDE_CODE_AGENT } from "../agents/claude-code.js";
import {
  MUSE_AGENT_DEF,
  MUSE_FEEDER,
  MUSE_PLUGIN_ID,
  museDataDir,
} from "../agents/muse.js";
import type { RegisteredAgentId } from "../agents/registry.js";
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
  // install without a flag configures it;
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

// A file install writes whole, and its text.
export interface InstalledFile {
  readonly file: string;
  readonly text: string;
}

// A command install runs once its files are in place.
export interface InstallCommand {
  readonly bin: string;
  readonly args: readonly string[];
}

// [LAW:types-are-the-program] What install does for an agent whose feeder
// candybar ships: the agent's plugin, which runs the feeder's start from the
// agent's own session-start hook, written beside the staged runtime; install's
// record of the environment the feeder runs in, written in the feeder's place;
// and the agent's own commands that install and trust the plugin, run once
// the files are in place.
export interface FeederInstall {
  readonly agent: AgentDefinition;
  // The flag that installs this agent's feeder alone.
  readonly flag: string;
  // The directory whose presence says the agent is on this machine.
  readonly requires: string;
  // `entry` is the staged command, `supportDir` the staged runtime's.
  files(entry: string, supportDir: string): readonly InstalledFile[];
  commands(supportDir: string): readonly InstallCommand[];
}

// [LAW:types-are-the-program] What install does for one agent: configure the
// statusline it runs, or install the feeder candybar ships for it.
export type AgentInstall =
  | { readonly kind: "statusline"; readonly target: InstallTarget }
  | { readonly kind: "feeder"; readonly feeder: FeederInstall };

// [LAW:locality-or-seam] Muse runs a user-scope plugin's SessionStart hook
// once the plugin is trusted, with Muse as its parent and only an allowlist
// of variables, MUSE_PLUGIN_DATA_DIR among them (`<data dir>/plugins/data/
// <plugin id>`). Its argv names a file inside the plugin, and the script's
// bytes are part of what Muse trusts, so the script names only what is
// install's own: the staged command. Install's environment lives in the
// record, where re-running install changes it without a new approval.
export function museFeederInstall(world: RecordWorld): FeederInstall {
  // [LAW:one-source-of-truth] Install's own home is its host's.
  const { home } = world.host;
  const dataDir = museDataDir(world.host.env, home, home);
  const place = feederPlace(MUSE_FEEDER.placeOf(dataDir));
  const pluginDir = (supportDir: string) =>
    path.join(supportDir, "muse-plugin");
  return {
    agent: MUSE_AGENT_DEF,
    flag: "--muse",
    requires: dataDir,
    files: (entry, supportDir) => [
      {
        file: path.join(pluginDir(supportDir), ".muse-plugin", "plugin.json"),
        text: `${JSON.stringify(
          {
            schemaVersion: 1,
            name: MUSE_PLUGIN_ID,
            displayName: "cc-candybar",
            version: PACKAGE_VERSION,
            description:
              "Draws the cc-candybar bar for each Muse session, with no feeder started by hand.",
            compat: { source: "native", manifestDir: ".muse-plugin" },
            capabilities: {
              hooks: [
                {
                  id: "feed",
                  event: "SessionStart",
                  command: ["sh", "hooks/feed.sh"],
                  timeoutMs: 10_000,
                },
              ],
            },
          },
          null,
          2,
        )}\n`,
      },
      {
        file: path.join(pluginDir(supportDir), "hooks", "feed.sh"),
        text: [
          "#!/bin/sh",
          "# Written by `cc-candybar install`: starts the feeder that relays this",
          "# Muse process's sessions to the bar. Muse's data directory is the one",
          "# its plugin data directory sits in.",
          `exec ${singleQuoted(entry)} feed ${MUSE_AGENT_DEF.id} --for "$PPID" --data-dir "\${MUSE_PLUGIN_DATA_DIR%/plugins/data/*}"`,
          "",
        ].join("\n"),
      },
      {
        file: place.record,
        text: recordText(recordedEnvironment(world.host.env)),
      },
    ],
    commands: (supportDir) => [
      {
        bin: "muse",
        args: ["plugins", "install", pluginDir(supportDir), "--scope", "user"],
      },
      { bin: "muse", args: ["plugins", "approve", MUSE_PLUGIN_ID] },
    ],
  };
}

// [LAW:types-are-the-program] What install does for each registered agent.
// Keyed by the registered ids, so the compiler asks for every agent's row
// and refuses one for an agent that is not registered.
const AGENT_INSTALLS: {
  readonly [Id in RegisteredAgentId]: (world: RecordWorld) => AgentInstall;
} = {
  [CLAUDE_CODE_AGENT.id]: (world) => ({
    kind: "statusline",
    target: claudeInstallTarget(world.claudeSettings),
  }),
  [ANTIGRAVITY_AGENT_DEF.id]: (world) => ({
    kind: "statusline",
    target: antigravityInstallTarget(world.antigravitySettings),
  }),
  [MUSE_AGENT_DEF.id]: (world) => ({
    kind: "feeder",
    feeder: museFeederInstall(world),
  }),
};

const agentInstalls = (world: RecordWorld): readonly AgentInstall[] =>
  Object.values(AGENT_INSTALLS).map((install) => install(world));

export function installTargetsFor(
  world: RecordWorld,
): readonly InstallTarget[] {
  return agentInstalls(world).flatMap((install) =>
    install.kind === "statusline" ? [install.target] : [],
  );
}

export function feederInstallsFor(
  world: RecordWorld,
): readonly FeederInstall[] {
  return agentInstalls(world).flatMap((install) =>
    install.kind === "feeder" ? [install.feeder] : [],
  );
}

// [LAW:effects-at-boundaries] The targets on this machine, asked of the disk
// where install acts on them.
export function presentTargets<T extends { readonly requires: string | null }>(
  targets: readonly T[],
): readonly T[] {
  return targets.filter(
    (target) => target.requires === null || fs.existsSync(target.requires),
  );
}
