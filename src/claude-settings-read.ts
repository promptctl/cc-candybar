// [LAW:effects-at-boundaries] The reads of Claude Code's settings files: the
// host opens them, and the paths and the parse both sides read are shared
// (src/claude-settings.ts).

import fs from "node:fs";
import path from "node:path";
import { types } from "node:util";
import { EMPTY_DOCUMENT, JSON_DIALECT } from "./config/json5-edit.js";
import { failed, ok, type Failed, type Ok } from "./utils/outcome.js";
import { readTextIfPresent } from "./utils/regular-text.js";
import {
  type ClaudeSettingsFiles,
  type JsonObject,
  isJsonObject,
} from "./claude-settings";

const cannotRead = (settingsPath: string, e: unknown): Error =>
  new Error(`cannot read ${settingsPath}: ${messageOf(e)}`, { cause: e });

// The settings file's bytes, or null when there is no file — the one absence
// with a meaning: Claude Code has written nothing yet.
export function readClaudeSettingsText(settingsPath: string): string | null {
  try {
    return readTextIfPresent(settingsPath);
  } catch (error) {
    throw new Error(`cannot read ${messageOf(error)}`, { cause: error });
  }
}

// [LAW:types-are-the-program] A settings file as it was read.
export interface ClaudeSettings {
  // Its bytes, null when there is no file: what a write over it must find
  // there still.
  readonly text: string | null;
  // The text an edit splices: the file's, or the empty document where Claude
  // Code has written nothing yet.
  readonly edited: string;
  readonly document: JsonObject;
}

// [LAW:one-source-of-truth] The ONE reading of Claude Code's settings as a
// document, shared by install and the auto-compact window. A missing file
// means Claude Code has written nothing yet. Existing text that does not
// parse, or parses to anything but an object,
// throws naming the file ([LAW:no-silent-failure]: Claude Code is not running
// with whatever a guess would say).
export function parseClaudeSettings(
  settingsPath: string,
  text: string | null,
): ClaudeSettings {
  if (text === null) return { text, edited: EMPTY_DOCUMENT, document: {} };
  let parsed: unknown;
  try {
    parsed = JSON_DIALECT.parse(text);
  } catch (e) {
    throw cannotRead(settingsPath, e);
  }
  if (!isJsonObject(parsed)) {
    throw new Error(`cannot read ${settingsPath}: not a JSON object`);
  }
  return { text, edited: text, document: parsed };
}

// The same reading as an outcome that says which phase failed: the file could
// not be read, or its text was not a settings document. A fact carries the
// phase (src/utils/outcome.ts), and the two are different repairs.
export function readClaudeSettingsOutcome(
  settingsPath: string,
): Ok<JsonObject> | Failed {
  let text: string | null;
  try {
    text = readClaudeSettingsText(settingsPath);
  } catch (e) {
    return failed(messageOf(e), "read");
  }
  try {
    return ok(parseClaudeSettings(settingsPath, text).document);
  } catch (e) {
    return failed(messageOf(e), "parse");
  }
}

// [LAW:types-are-the-program] The statusLine setting as cc-candybar reads it:
// the command it sets, as written, null when it sets none.
export interface StatusLine {
  readonly command: string | null;
}

// [LAW:one-source-of-truth] Whether a command names something to run. A blank
// one names nothing, as an absent one does, yet it is set: a later file's
// blank replaces an earlier file's command.
export function namesCommand(command: string | null): command is string {
  return command !== null && command.trim() !== "";
}

// [LAW:parse-dont-validate] The setting, or null when it is unset. Any other
// shape is refused naming the file and the key, so nothing acts on a
// malformed setting as though it were one.
export function parseStatusLine(
  settingsPath: string,
  settings: JsonObject,
): StatusLine | null {
  const { statusLine } = settings;
  if (statusLine === undefined) return null;
  if (!isJsonObject(statusLine))
    throw malformed(settingsPath, "statusLine", "an object", statusLine);
  const { command } = statusLine;
  if (command === undefined) return { command: null };
  if (typeof command !== "string")
    throw malformed(settingsPath, "statusLine.command", "a string", command);
  return { command };
}

// [LAW:types-are-the-program] The statusLine a user's settings files give
// every session: managed settings over the user's own file. Claude Code alone
// sees the levels that outrank these (an MDM profile, server-managed settings,
// `--settings`), and a project's files reach that project's sessions alone.
export type SessionStatusLine =
  | {
      readonly kind: "command";
      readonly command: string;
      // The settings file the command comes from.
      readonly from: string;
      // The settings `env`, which Claude Code lays over its own environment
      // for the processes it starts.
      readonly env: Readonly<Record<string, string>>;
    }
  // The statusLine that wins, in `from`, names no command.
  | { readonly kind: "no-command"; readonly from: string }
  | { readonly kind: "unset"; readonly files: ClaudeSettingsFiles };

// What one settings file says of the statusline: the setting, and the `env`
// its command runs with.
export interface SettingsLevel {
  readonly file: string;
  readonly statusLine: StatusLine | null;
  readonly env: Readonly<Record<string, string>>;
}

export function settingsLevel(
  file: string,
  document: JsonObject,
): SettingsLevel {
  return {
    file,
    statusLine: parseStatusLine(file, document),
    env: parseEnv(file, document),
  };
}

// [LAW:parse-dont-validate] Antigravity CLI allows a deprecated boolean
// `statusLine` (`true`/`false`) alongside the command object. Treat a boolean
// as carrying no command so install can upgrade it cleanly; any other
// non-object shape is still refused by parseStatusLine.
export function parseAntigravityStatusLine(
  settingsPath: string,
  settings: JsonObject,
): StatusLine | null {
  if (typeof settings.statusLine === "boolean") return null;
  return parseStatusLine(settingsPath, settings);
}

// Read Antigravity CLI's single settings file as a SessionStatusLine, or null
// when the file is absent or sets no statusLine command object.
export function readAntigravityStatusLine(
  settingsPath: string,
): SessionStatusLine | null {
  const text = readClaudeSettingsText(settingsPath);
  if (text === null) return null;
  const document = parseClaudeSettings(settingsPath, text).document;
  const statusLine = parseAntigravityStatusLine(settingsPath, document);
  if (statusLine === null) return null;
  return namesCommand(statusLine.command)
    ? {
        kind: "command",
        command: statusLine.command,
        from: settingsPath,
        env: {},
      }
    : { kind: "no-command", from: settingsPath };
}

export function readSessionStatusLine(
  files: ClaudeSettingsFiles,
): SessionStatusLine {
  return sessionStatusLine(files, levelsAt("user", [files.userFile]));
}

// [LAW:one-source-of-truth] Claude Code's precedence over the files every
// session reads: managed settings over the user's file. The managed files
// merge `managed-settings.json` first, then each visible `*.json` in
// `managed-settings.d/` alphabetically, each later file over the earlier
// (code.claude.com/docs/en/managed-settings). The highest level that sets
// `statusLine` takes it whole, and the managed files merge it key by key as
// they do their nested blocks, so the command is the last managed file's that
// sets one. `env` merges key by key throughout. `user` is the user's file as
// it stands, or as an install will leave it.
export function sessionStatusLine(
  files: ClaudeSettingsFiles,
  user: readonly SettingsLevel[],
): SessionStatusLine {
  const dropIns = path.join(files.managedDir, "managed-settings.d");
  const managed = levelsAt("managed", [
    path.join(files.managedDir, "managed-settings.json"),
    ...visibleJsonFiles(dropIns).map((name) => path.join(dropIns, name)),
  ]);
  const setters = (levels: readonly SettingsLevel[]) =>
    levels.flatMap(({ file, statusLine }) =>
      statusLine === null ? [] : [{ from: file, command: statusLine.command }],
    );
  const taken = setters(managed).length > 0 ? setters(managed) : setters(user);
  const winner = taken.at(-1);
  if (winner === undefined) return { kind: "unset", files };
  const set = taken.findLast((s) => s.command !== null) ?? winner;
  return namesCommand(set.command)
    ? {
        kind: "command",
        command: set.command,
        from: set.from,
        env: Object.assign({}, ...[...user, ...managed].map((l) => l.env)),
      }
    : { kind: "no-command", from: set.from };
}

// Claude Code skips zero-byte managed files. All other present files must
// parse as settings before their values can take precedence.
function levelsAt(
  level: "user" | "managed",
  paths: readonly string[],
): SettingsLevel[] {
  return paths.flatMap((file) => {
    const text = readClaudeSettingsText(file);
    return text === null || (level === "managed" && text === "")
      ? []
      : [settingsLevel(file, parseClaudeSettings(file, text).document)];
  });
}

// [LAW:parse-dont-validate] The variables a settings file's `env` sets.
function parseEnv(
  settingsPath: string,
  settings: JsonObject,
): Readonly<Record<string, string>> {
  const { env } = settings;
  if (env === undefined) return {};
  if (!isJsonObject(env))
    throw malformed(settingsPath, "env", "an object", env);
  return Object.fromEntries(
    Object.entries(env).map(([name, value]) => {
      if (typeof value !== "string")
        throw malformed(settingsPath, `env.${name}`, "a string", value);
      return [name, value];
    }),
  );
}

// A directory's `*.json` entries that are not hidden, in alphabetical order; a
// directory that does not exist has none. The docs say "alphabetically" and no
// more, so the order is JavaScript's own, by UTF-16 code unit.
function visibleJsonFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((name) => !name.startsWith(".") && name.endsWith(".json"))
      .sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw cannotRead(dir, e);
  }
}

const malformed = (
  settingsPath: string,
  key: string,
  wanted: string,
  found: unknown,
): Error =>
  new Error(
    `cannot read ${settingsPath}: ${key} is ${JSON.stringify(found)}, not ${wanted}`,
  );

const messageOf = (e: unknown): string =>
  types.isNativeError(e) ? e.message : String(e);
