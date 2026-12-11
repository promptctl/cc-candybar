import fs from "node:fs";
import { hostBundleRecordText } from "../daemon/host-bundle";
import { hostBundlePath } from "../daemon/paths";
import {
  readSessionStatusLine,
  type SessionStatusLine,
} from "../claude-settings-read";
import { PRINT_BUNDLE_ENV, parseBundleAnswer } from "../cli-flags";
import {
  INHERIT_FROM_OWNER,
  failureText,
  type LaunchResult,
} from "../proc/launcher";
import { presence } from "../utils/presence";
import { readTextIfPresent } from "../utils/regular-text";
import {
  changeInstallation,
  type Finish,
  type InstallChanges,
} from "./changes";
import type { InstallWorld, RecordWorld } from "./world";

// [LAW:one-source-of-truth] What makes a bundle the install is the statusline
// Claude Code runs in every session: the bundle is the install when that
// command's client names it as the bundle it runs. The record the host starts
// from is that fact, resolved once and kept where a client that finds no host
// can read it. A deploy can record its own checkout. An install can record
// the runtime it staged or the checkout it installed from. Both require the
// configured client to confirm the exact path.
//
// The command is run and its client asked, never read for words: a launcher
// script, a wrapper or a pipeline can stand between the text and the client,
// and only running it says which client it reaches.

type StatusLineCommand = Extract<SessionStatusLine, { kind: "command" }>;

// [LAW:types-are-the-program] What the statusline's client said when asked
// which bundle it runs.
type ClientAnswer =
  // A bundle that is there, by its real path.
  | { readonly kind: "named"; readonly bundle: string }
  // No bundle that is there, and why: a program that does not know the
  // question, a client that failed or never finished, a path that is gone.
  | { readonly kind: "unanswered"; readonly why: string };

// [LAW:types-are-the-program] What asking the statusline settled. Only an
// answer naming a bundle says what the bar runs; a command that names none
// says nothing about it, and is never taken for one that runs another.
export type Recording =
  | {
      readonly kind: "recorded";
      readonly bundle: string;
      readonly statusLine: StatusLineCommand;
    }
  | {
      readonly kind: "no-statusline";
      readonly statusLine: Exclude<SessionStatusLine, StatusLineCommand>;
    }
  | {
      readonly kind: "runs-another";
      readonly statusLine: StatusLineCommand;
      // The bundle the statusline's client runs, by its real path.
      readonly runs: string;
    }
  | {
      readonly kind: "unanswered";
      readonly statusLine: StatusLineCommand;
      readonly why: string;
    };

// Room for a client that starts Node to answer, and an end for a statusline
// that never does.
const ANSWER_TIMEOUT_MS = 10_000;

// Claude Code runs the command in a shell, with its settings `env` over its own
// environment. Three things stand in for a session's own context: the
// installer's environment for Claude Code's, nothing on stdin for the hook's
// JSON, and the home directory for the session's directory, so the directory a
// deploy runs from cannot make a relative command name it.
async function askStatusLineClient(
  statusLine: StatusLineCommand,
  world: InstallWorld,
): Promise<ClientAnswer> {
  return clientAnswer(
    await world.launcher.launch({
      bin: "/bin/sh",
      args: ["-c", statusLine.command],
      cwd: world.host.home,
      environment: INHERIT_FROM_OWNER,
      envOverlay: { ...statusLine.env, [PRINT_BUNDLE_ENV]: "1" },
      stdinInput: "",
      timeoutMs: ANSWER_TIMEOUT_MS,
      category: "install.statusline",
    }),
  );
}

// [LAW:parse-dont-validate] The client's answer is what the command printed,
// however the command then ended: a wrapper can fail, or hang, after its
// client has answered. How it ended is only the reason there is no answer.
function clientAnswer(r: LaunchResult): ClientAnswer {
  const answer = parseBundleAnswer(r.stdout);
  if (answer.kind === "unanswered")
    return { kind: "unanswered", why: r.ok ? answer.why : failureText(r) };
  const there = presence(answer.bundle);
  return there === "present"
    ? { kind: "named", bundle: fs.realpathSync(answer.bundle) }
    : {
        kind: "unanswered",
        why:
          there === "absent"
            ? `named ${answer.bundle}, which is not there`
            : `named ${answer.bundle}, which cannot be read: ${there.error}`,
      };
}

async function recordingOf(
  bundles: readonly [string, ...string[]],
  statusLine: SessionStatusLine,
  world: InstallWorld,
): Promise<Recording> {
  if (statusLine.kind !== "command")
    return { kind: "no-statusline", statusLine };
  const client = await askStatusLineClient(statusLine, world);
  if (client.kind === "unanswered")
    return { kind: "unanswered", statusLine, why: client.why };
  // [LAW:one-source-of-truth] Real paths for exact equality, never a prefix:
  // a worktree can sit inside a checkout. The record holds the path compared.
  return bundles.some((bundle) => client.bundle === fs.realpathSync(bundle))
    ? { kind: "recorded", bundle: client.bundle, statusLine }
    : {
        kind: "runs-another",
        statusLine,
        runs: client.bundle,
      };
}

// [LAW:single-enforcer] Whether a recording fails the command that made it:
// only when the statusline's client did not say which bundle it runs, since
// then nothing says what the bar runs. The changes around the record stand,
// as none of them rests on the answer, and the command exits non-zero, so an
// install or a deploy that could not record is never taken for one that did.
export function recordingFails(recording: Recording): boolean {
  return recording.kind === "unanswered";
}

// [LAW:single-enforcer] The one way a bundle is recorded. What it rests on is
// read before the install changes anything (the statusline, the record as it
// stands); the client is asked once the install has published, because only
// then can a client the install staged answer. The record is written as a
// change of that install, so a write that fails puts the install back.
export function recordingStep(
  bundles: readonly [string, ...string[]],
  statusLine: SessionStatusLine,
  world: InstallWorld,
  changes: InstallChanges,
): Finish<Recording> {
  const record = hostBundlePath(world.host);
  const was = readTextIfPresent(record);
  return async () => {
    const recording = await recordingOf(bundles, statusLine, world);
    if (recording.kind === "recorded")
      changes.writeText(record, was, hostBundleRecordText(recording.bundle));
    return recording;
  };
}

// A checkout's deploy: it stages nothing, so recording is its whole install.
export async function recordIfInstall(
  bundle: string,
  world: RecordWorld,
): Promise<Recording> {
  const outcome = await changeInstallation(world, async (changes) =>
    recordingStep(
      [bundle],
      readSessionStatusLine(world.claudeSettings),
      world,
      changes,
    ),
  );
  process.stdout.write(recordingMessage(outcome));
  return outcome;
}

export function recordingMessage(recording: Recording): string {
  switch (recording.kind) {
    case "recorded":
      return (
        `Claude Code is configured to use ${recording.bundle}\n` +
        `  Settings  ${recording.statusLine.from}\n`
      );
    case "runs-another":
      return (
        "Claude Code uses a separate installation.\n" +
        `  Runtime   ${recording.runs}\n` +
        `  Command   ${recording.statusLine.command}\n` +
        `  Settings  ${recording.statusLine.from}\n`
      );
    case "no-statusline":
      return recording.statusLine.kind === "unset"
        ? `No Claude Code statusline is configured in ${recording.statusLine.files.userFile} or ${recording.statusLine.files.managedDir}.\n`
        : `No statusline command is configured in ${recording.statusLine.from}.\n`;
    case "unanswered":
      return (
        "Could not verify the Claude Code statusline.\n" +
        `  Settings  ${recording.statusLine.from}\n` +
        `  Command   ${recording.statusLine.command}\n` +
        `  Reason    ${recording.why}\n`
      );
  }
}
