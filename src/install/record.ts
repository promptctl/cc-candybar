import fs from "node:fs";
import type { Host } from "../host";
import { hostBundleRecordText } from "../daemon/host-bundle";
import { hostBundlePath } from "../daemon/paths";
import type { ClaudeSettingsFiles } from "../claude-settings";
import {
  readSessionStatusLine,
  type SessionStatusLine,
} from "../claude-settings-read";
import { PRINT_BUNDLE_ENV, bundleOfAnswer } from "../cli-flags";
import { INHERIT_FROM_OWNER, failureText } from "../proc/launcher";
import type { OneShotLauncher } from "../proc/launch";
import { readTextIfPresent } from "../utils/regular-text";
import { transacted } from "./changes";
import { withInstallClaim } from "./claim";

// [LAW:one-source-of-truth] What makes a bundle the install is the statusline
// Claude Code runs in every session: the bundle is the install when that
// command's client names it as the bundle it runs. The record the host starts
// from is that fact, resolved once and kept where a client that finds no host
// can read it. Both writers record through here, each for the bundle it holds:
// the install for the bundle it staged, once that is in place, and a
// checkout's deploy for itself. A bundle the statusline does not run (a
// worktree built beside the install, a staged copy a launcher passes over)
// records nothing, so building or staging one never moves the host.
//
// The command is run and its client asked, never read for words: a launcher
// script, a wrapper or a pipeline can stand between the text and the client,
// and only running it says which client it reaches.

// What recording acts on: the machine, the commands it runs, and the settings
// files Claude Code takes the statusline from.
export interface RecordWorld {
  readonly host: Host;
  readonly launcher: Pick<OneShotLauncher, "launchSync">;
  readonly claudeSettings: ClaudeSettingsFiles;
}

// [LAW:types-are-the-program] What the statusline's client said it runs.
type ClientAnswer =
  | { readonly kind: "named"; readonly bundle: string }
  | { readonly kind: "unnamed"; readonly why: string };

export type Recording =
  | { readonly kind: "recorded"; readonly bundle: string }
  | { readonly kind: "no-statusline" }
  | {
      readonly kind: "runs-another";
      readonly from: string;
      readonly command: string;
      readonly client: ClientAnswer;
    };

// Room for a client that starts Node to answer, and an end for a statusline
// that never does.
const ANSWER_TIMEOUT_MS = 10_000;

// Claude Code runs the command in a shell, with its settings `env` over its own
// environment. The question is asked with nothing on stdin, and from the home
// directory, so the directory a deploy runs from cannot make a relative
// command name it.
function askStatusLineClient(
  statusLine: Extract<SessionStatusLine, { kind: "command" }>,
  world: Pick<RecordWorld, "host" | "launcher">,
): ClientAnswer {
  const r = world.launcher.launchSync({
    bin: "/bin/sh",
    args: ["-c", statusLine.command],
    cwd: world.host.home,
    environment: INHERIT_FROM_OWNER,
    envOverlay: { ...statusLine.env, [PRINT_BUNDLE_ENV]: "1" },
    stdinInput: "",
    timeoutMs: ANSWER_TIMEOUT_MS,
    category: "install.statusline",
  });
  if (!r.ok) return { kind: "unnamed", why: failureText(r) };
  const named = bundleOfAnswer(r.stdout);
  if (named === null) {
    // Quoted, because a statusline that does not answer prints its bar.
    const printed = r.stdout.trim().split("\n")[0]!;
    return {
      kind: "unnamed",
      why:
        printed === ""
          ? "printed nothing"
          : `printed ${JSON.stringify(printed)}`,
    };
  }
  // [LAW:no-silent-failure] A path that is not there names no bundle anything
  // could start.
  return fs.existsSync(named)
    ? { kind: "named", bundle: fs.realpathSync(named) }
    : { kind: "unnamed", why: `named ${named}, which is not there` };
}

// Records `bundle` when the statusline's client names it. The question is
// asked under the install claim, so no install changes the statusline between
// the answer and the write. Only the write is journaled: a settings file that
// does not read refuses before anything changes, and says only that.
export function recordIfInstall(bundle: string, world: RecordWorld): Recording {
  const { home } = world.host;
  return withInstallClaim(home, world.launcher, () => {
    const statusLine = readSessionStatusLine(world.claudeSettings);
    if (statusLine.kind === "none") return { kind: "no-statusline" };
    const client = askStatusLineClient(statusLine, world);
    // [LAW:one-source-of-truth] Real paths for exact equality, never a prefix:
    // a worktree can sit inside a checkout.
    if (client.kind === "unnamed" || client.bundle !== fs.realpathSync(bundle))
      return {
        kind: "runs-another",
        from: statusLine.from,
        command: statusLine.command,
        client,
      };
    return transacted((changes) => {
      const record = hostBundlePath(world.host);
      changes.writeText(
        record,
        readTextIfPresent(record),
        hostBundleRecordText(bundle),
      );
      return { kind: "recorded", bundle } as const;
    }, home);
  });
}

export function recordingMessage(
  bundle: string,
  recording: Recording,
  files: ClaudeSettingsFiles,
): string {
  switch (recording.kind) {
    case "recorded":
      return `Recorded ${recording.bundle} as the host's bundle\n`;
    case "no-statusline":
      return `Host bundle not recorded: no statusLine command is set in ${files.userFile} or in the managed settings in ${files.managedDir}.\n`;
    case "runs-another": {
      const { client } = recording;
      return `Host bundle not recorded: ${bundle} is not the install. The statusLine command in ${recording.from} is ${recording.command}, and ${
        client.kind === "named"
          ? `it runs ${client.bundle}`
          : `it names no bundle: it ${client.why}`
      }.\n`;
    }
  }
}
