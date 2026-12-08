// `cc-candybar <renderer>`: sets the renderer of the Claude Code session it
// runs in, typed as `! cndy web` at that session's prompt. It writes the one
// setting into the session's own config layer (src/config/session-config.ts),
// which the host already watches, so the bar switches as it would for a hand
// edit of that file. It asks no daemon anything: any build of the command
// works beside any running daemon, and with none running the next draw reads
// the file.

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
  picksOf,
  readSessionConfig,
  refusalOf,
  sessionConfigWith,
  settingPicksOf,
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

// [LAW:locality-or-seam] Where a session's config layer is kept, as this
// command reaches it.
export interface SessionConfigFile {
  fileOf(session: SessionId): string;
  // The file's text, null for none. Throws for a file that is there and
  // cannot be read.
  read(file: string): string | null;
  write(file: string, text: string): void;
}

const failed = (stderr: string): CliPlan => ({ stdout: "", stderr, code: 1 });

// [LAW:effects-at-boundaries] The command's whole decision, over the file it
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
  const file = files.fileOf(id.id);
  const config = readSessionConfig(files.read(file));
  // [LAW:no-silent-failure] A layer no setting can be written into is left
  // as its author wrote it, and the command says why.
  const refusal = refusalOf(config);
  if (refusal !== null)
    return failed(
      `${name}: ${file} ${refusal}, so the renderer was not written into it\n`,
    );
  const picks = new Map(picksOf(config));
  picks.set(RENDERER_SETTING, renderer);
  const text = sessionConfigWith(config, settingPicksOf(picks));
  // A layer holding a renderer holds a setting, and only a layer holding
  // none is no file.
  if (text === null)
    throw new Error(`a session's config holding a renderer came out empty`);
  files.write(file, text);
  const { label, needs } = RENDERERS[renderer];
  const caveat =
    needs === ""
      ? ""
      : `It needs ${needs}; until this session has that, the bar says so.\n`;
  return {
    stdout: `${RENDERER_GLYPH} This session's renderer is ${label} (${file}).\n${caveat}`,
    stderr: "",
    code: 0,
  };
}

// [LAW:effects-at-boundaries] The layers as the disk holds them, under the
// state directory this shell names. A daemon spawned from the user's shells
// reads the same one; a shell whose XDG_STATE_HOME differs from the daemon's
// writes a file that daemon never reads.
export function sessionConfigFileOn(host: Host): SessionConfigFile {
  return {
    fileOf: (session) =>
      path.join(sessionsDir(host), session, SESSION_FILES.config),
    read: (file) => readTextIfPresent(file),
    write: (file, text) => {
      // [LAW:single-enforcer] exception: the daemon's session directories
      // (src/daemon/session-dirs.ts) are made by the one holder that keeps
      // their bound, and a running daemon's count does not include this one
      // until it holds the session. A session that has drawn a bar already
      // has its directory; for one that has not, this makes it, and the
      // daemon's next listing counts it.
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      // A file someone made keeps the mode they gave it.
      writeAtomic(file, text, filePermissions(file) ?? 0o600);
    },
  };
}
