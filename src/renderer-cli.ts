// `cc-candybar <renderer>`: sets the renderer of the Claude Code session it
// runs in, typed as `! cndy web` at that session's prompt. It writes the one
// setting into the session's own config layer (src/config/session-config.ts),
// which the host already watches, so the bar switches as it would for a hand
// edit of that file. It asks no daemon anything: any build of the command
// works beside any running daemon.

import fs from "node:fs";
import path from "node:path";
import type { CliPlan } from "./cli-plan.js";
import {
  RENDERER_GLYPH,
  RENDERER_SETTING,
  RENDERERS,
  type Renderer,
} from "./config/lanes.js";
import {
  readSessionConfig,
  sessionConfigTaking,
} from "./config/session-config.js";
import { sessionsDir } from "./daemon/paths.js";
import { SESSION_FILES } from "./daemon/foundations/session-files.js";
import {
  parseSessionId,
  type SessionId,
} from "./daemon/foundations/session-id.js";
import type { Host } from "./host.js";
import { filePermissions, writeAtomic } from "./utils/atomic-write.js";
import { readTextIfPresent } from "./utils/regular-text.js";

// Claude Code names the session in every shell it starts, a `!` command's
// included.
export const SESSION_ENV = "CLAUDE_CODE_SESSION_ID";

// [LAW:locality-or-seam] A session's directory and the config layer in it,
// as this command reaches them.
export interface SessionConfigFile {
  dirOf(session: SessionId): string;
  fileOf(session: SessionId): string;
  // Whether the session's directory is there. Throws for one that is there
  // and cannot be looked at.
  kept(session: SessionId): boolean;
  // The layer's text, null for none. Throws for a file that is there and
  // cannot be read.
  read(session: SessionId): string | null;
  // The layer becomes `text`, or no file for null.
  write(session: SessionId, text: string | null): void;
}

const failed = (stderr: string): CliPlan => ({ stdout: "", stderr, code: 1 });

// [LAW:effects-at-boundaries] The command's whole decision, over the files it
// is handed: which session, the layer's text once it holds the renderer, and
// what is said. Its one effect is the write, made through the port.
export function rendererPlan(
  renderer: Renderer,
  args: readonly string[],
  session: string | undefined,
  files: SessionConfigFile,
): CliPlan {
  const name = `cc-candybar ${renderer}`;
  // [LAW:no-silent-failure] A word after the renderer is a mistake, never
  // something read past.
  if (args.length > 0)
    return failed(
      `${name}: takes no arguments, got ${args.map((a) => JSON.stringify(a)).join(" ")}\n`,
    );
  if (session === undefined)
    return failed(
      `${name}: sets the renderer of the Claude Code session it runs in, and ${SESSION_ENV} is not set here: run it from that session, as \`! ${name}\` at its prompt\n`,
    );
  const id = parseSessionId(session);
  if (!id.ok) return failed(`${name}: ${SESSION_ENV} ${id.problem}\n`);
  // [LAW:no-silent-failure] The daemon keeps a directory for every session
  // whose bar it draws, under the state directory of the shell that spawned
  // it, which need not be this one's. A file written where that daemon never
  // looks would change nothing, so the command writes only into a directory
  // the daemon made, and says so when there is none.
  // [LAW:single-enforcer] It makes no directory: the daemon's session
  // directories have one maker, which keeps their bound.
  if (!files.kept(id.id))
    return failed(
      `${name}: this session has no directory at ${files.dirOf(id.id)}, so nothing was written. The daemon keeps one for every session whose bar it draws, so either this session's bar has not drawn yet, or the daemon was started from a shell whose XDG_STATE_HOME is not this one's\n`,
    );
  const file = files.fileOf(id.id);
  const taken = sessionConfigTaking(readSessionConfig(files.read(id.id)), [
    [RENDERER_SETTING, renderer],
  ]);
  // [LAW:no-silent-failure] A layer no setting can be written into is left
  // as its author wrote it, and the command says why.
  if ("refused" in taken)
    return failed(
      `${name}: ${file}: ${taken.refused}, so the renderer was not written into it\n`,
    );
  files.write(id.id, taken.text);
  const { label, needs } = RENDERERS[renderer];
  const caveat =
    needs === ""
      ? ""
      : `It needs ${needs}; until this session has that, the bar says so.\n`;
  // [LAW:no-silent-failure] What the command did is a write, and it says no
  // more: the bar moves when its daemon hears the file.
  return {
    stdout: `${RENDERER_GLYPH} This session's config now picks ${label} (${file}); the bar switches when its daemon hears the file.\n${caveat}`,
    stderr: "",
    code: 0,
  };
}

// [LAW:effects-at-boundaries] The session directories as the disk holds
// them, under the state directory this shell names.
export function sessionConfigFileOn(host: Host): SessionConfigFile {
  const dirOf = (session: SessionId): string =>
    path.join(sessionsDir(host), session);
  const fileOf = (session: SessionId): string =>
    path.join(dirOf(session), SESSION_FILES.config);
  return {
    dirOf,
    fileOf,
    kept: (session) => {
      try {
        return fs.statSync(dirOf(session)).isDirectory();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw e;
      }
    },
    read: (session) => readTextIfPresent(fileOf(session)),
    write: (session, text) => {
      const file = fileOf(session);
      if (text === null) {
        fs.rmSync(file, { force: true });
        return;
      }
      // A file someone made keeps the mode they gave it.
      writeAtomic(file, text, filePermissions(file) ?? 0o600);
    },
  };
}
