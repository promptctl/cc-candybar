// `cc-candybar <renderer>`: sets the renderer of the Claude Code session it
// runs in, typed as `! cndy web` at that session's prompt. It writes the one
// setting into the session's own config layer (src/config/session-config.ts),
// which the host already watches, so the bar switches as it would for a hand
// edit of that file. It asks no daemon anything: any build of the command
// works beside any running daemon.

import fs from "node:fs";
import path from "node:path";
import type { CliPlan } from "./cli-plan.js";
import { RENDERER_SETTING, RENDERERS, type Renderer } from "./config/lanes.js";
import { RENDERER_GLYPH } from "./config/glyph-library.js";
import {
  readSessionConfig,
  sessionConfigTaking,
} from "./config/session-config.js";
import { sessionsDir } from "./daemon/paths.js";
import {
  putSessionConfig,
  sessionConfigFileOf,
} from "./daemon/session-configs.js";
import {
  parseSessionId,
  type SessionId,
} from "./daemon/foundations/session-id.js";
import type { Host } from "./host.js";
import { asError } from "./utils/atomic-write.js";
import { readTextIfPresent } from "./utils/regular-text.js";
import { SESSION_ENV_VARS } from "./agents/registry.js";

// [LAW:locality-or-seam] A session's config layer, as this command reaches
// it.
export interface SessionConfigFile {
  fileOf(session: SessionId): string;
  // The layer's text, null for none. Throws for a file that is there and
  // cannot be read.
  read(session: SessionId): string | null;
  // The layer becomes `text`, put as every writer of one puts it:
  // "written", or "no directory" for a session with no directory to put it
  // in. Throws for any other failure.
  write(session: SessionId, text: string | null): "written" | "no directory";
}

const failed = (stderr: string): CliPlan => ({ stdout: "", stderr, code: 1 });

// [LAW:effects-at-boundaries] The command's whole decision, over the files it
// is handed: which session, the layer's text once it holds the renderer, and
// what is said. Its one effect is the write, made through the port.
export function rendererPlan(
  renderer: Renderer,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  files: SessionConfigFile,
): CliPlan {
  const name = `cc-candybar ${renderer}`;
  // [LAW:no-silent-failure] A word after the renderer is a mistake, never
  // something read past.
  if (args.length > 0)
    return failed(
      `${name}: takes no arguments, got ${args.map((a) => JSON.stringify(a)).join(" ")}\n`,
    );
  // Each coding agent names its session in every shell it starts, a `!`
  // command's included. A shell that inherited two agents' names cannot say
  // which session it runs in, and the command writes neither.
  const named = SESSION_ENV_VARS.filter(
    (variable) => (env[variable] ?? "") !== "",
  );
  if (named.length === 0)
    return failed(
      `${name}: sets the renderer of the agent session it runs in, and none of ${SESSION_ENV_VARS.join(", ")} is set here: run it from that session, as \`! ${name}\` at its prompt\n`,
    );
  if (named.length > 1)
    return failed(
      `${name}: this shell names more than one agent session (${named.map((v) => `${v}=${env[v]}`).join(", ")}), so which one it runs in is unknown: run it from a shell only that session started\n`,
    );
  const [variable] = named as [string];
  const id = parseSessionId(env[variable]);
  if (!id.ok) return failed(`${name}: ${variable} ${id.problem}\n`);
  const file = files.fileOf(id.id);
  // [LAW:no-silent-failure] A layer that cannot be read or written is said
  // by its file, and the renderer is not written.
  const notWritten = (why: string): CliPlan =>
    failed(`${name}: ${file}: ${why}, so the renderer was not written\n`);
  let wrote: "written" | "no directory";
  try {
    const taken = sessionConfigTaking(readSessionConfig(files.read(id.id)), [
      [RENDERER_SETTING, renderer],
    ]);
    // A layer no setting can be written into is left as its author wrote it.
    if ("refused" in taken) return notWritten(taken.refused);
    wrote = files.write(id.id, taken.text);
  } catch (e) {
    return notWritten(asError(e).message);
  }
  // [LAW:no-silent-failure] The daemon keeps a directory for every session
  // whose bar it draws, under the state directory of the shell that spawned
  // it. The command makes none (the directories have one maker, which keeps
  // their bound), so a session with none here is refused: its bar has not
  // drawn, or its daemon keeps its state under another XDG_STATE_HOME. A
  // directory an earlier daemon left here passes; the file named below is
  // where the write went.
  if (wrote === "no directory")
    return failed(
      `${name}: this session has no directory for ${file}; no data was written. The daemon creates a directory for each session it renders. Either the bar for this session has not rendered yet, or the daemon was started with an XDG_STATE_HOME different from the current shell.\n`,
    );
  const { label, needs } = RENDERERS[renderer];
  const caveat =
    needs === ""
      ? ""
      : `This renderer requires ${needs}. Until the requirement is satisfied, the bar displays the requirement.\n`;
  // [LAW:no-silent-failure] What the command did is a write, and it says no
  // more: the bar moves when its daemon hears the file.
  return {
    stdout: `${RENDERER_GLYPH} The configuration for this session now selects ${label} (${file}). The bar will switch renderers when the daemon detects the file change.\n${caveat}`,
    stderr: "",
    code: 0,
  };
}

// [LAW:effects-at-boundaries] The layers as the disk holds them, under the
// state directory this shell names, put as the host puts them.
export function sessionConfigFileOn(host: Host): SessionConfigFile {
  const fileOf = (session: SessionId): string =>
    sessionConfigFileOf(sessionsDir(host), session);
  return {
    fileOf,
    read: (session) => readTextIfPresent(fileOf(session)),
    write: (session, text) => {
      try {
        putSessionConfig(fileOf(session), text);
        return "written";
      } catch (e) {
        // The failure is the session's directory being absent only when it
        // is; a missing directory a link points into is the link's.
        const absent =
          (e as NodeJS.ErrnoException).code === "ENOENT" &&
          !fs.existsSync(path.dirname(fileOf(session)));
        if (absent) return "no directory";
        throw e;
      }
    },
  };
}
