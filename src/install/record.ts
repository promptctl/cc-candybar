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
// can read it. Both writers record through here, each for the bundle it holds:
// the install for the bundle it staged, once that is in place, and a
// checkout's deploy for itself. A bundle the statusline does not run (a
// worktree built beside the install, a staged copy a launcher passes over)
// records nothing, so building or staging one never moves the host.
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
  // The command ran to its end and named no bundle that is there.
  | { readonly kind: "unnamed"; readonly why: string };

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
      readonly kind: "declined";
      readonly bundle: string;
      readonly statusLine: StatusLineCommand;
      readonly client: ClientAnswer;
    };

// Room for a client that starts Node to answer, and an end for a statusline
// that never does.
const ANSWER_TIMEOUT_MS = 10_000;

// Claude Code runs the command in a shell, with its settings `env` over its own
// environment. Three things stand in for a session's own context: the
// installer's environment for Claude Code's, nothing on stdin for the hook's
// JSON, and the home directory for the session's directory, so the directory a
// deploy runs from cannot make a relative command name it.
function askStatusLineClient(
  statusLine: StatusLineCommand,
  world: InstallWorld,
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
  // [LAW:no-silent-failure] Any end but an exit of its own leaves unknown
  // which bundle the bar runs, so the install cannot stand on it.
  if (!r.ok && r.reason !== "non-zero")
    throw new Error(
      `the statusLine command in ${statusLine.from} is ${statusLine.command}, and it could not be asked which bundle it runs: ${failureText(r)}`,
    );
  return clientAnswer(r);
}

// [LAW:parse-dont-validate] How the asked command ended, as its answer: a
// cc-candybar that answers, or a program that does not know the question.
function clientAnswer(r: LaunchResult): ClientAnswer {
  if (!r.ok) return { kind: "unnamed", why: failureText(r) };
  const answer = parseBundleAnswer(r.stdout);
  if (answer.kind === "unanswered") return { kind: "unnamed", why: answer.why };
  const there = presence(answer.bundle);
  return there === "present"
    ? { kind: "named", bundle: fs.realpathSync(answer.bundle) }
    : {
        kind: "unnamed",
        why:
          there === "absent"
            ? `named ${answer.bundle}, which is not there`
            : `named ${answer.bundle}, which cannot be read: ${there.error}`,
      };
}

function recordingOf(
  bundle: string,
  statusLine: SessionStatusLine,
  world: InstallWorld,
): Recording {
  if (statusLine.kind !== "command")
    return { kind: "no-statusline", statusLine };
  const client = askStatusLineClient(statusLine, world);
  // [LAW:one-source-of-truth] Real paths for exact equality, never a prefix:
  // a worktree can sit inside a checkout. The record holds the path compared.
  return client.kind === "named" && client.bundle === fs.realpathSync(bundle)
    ? { kind: "recorded", bundle: client.bundle, statusLine }
    : { kind: "declined", bundle, statusLine, client };
}

// [LAW:single-enforcer] The one way a bundle is recorded. What it rests on is
// read before the install changes anything (the statusline, the record as it
// stands); the client is asked once the install has published, because only
// then can a client the install staged answer. The record is written as a
// change of that install, so a write that fails, or a question that gets no
// answer, puts the install back, while a client that names another bundle is
// a report and the install stands.
export function recordingStep(
  bundle: string,
  statusLine: SessionStatusLine,
  world: InstallWorld,
  changes: InstallChanges,
): Finish<Recording> {
  const record = hostBundlePath(world.host);
  const was = readTextIfPresent(record);
  return () => {
    const recording = recordingOf(bundle, statusLine, world);
    if (recording.kind === "recorded")
      changes.writeText(record, was, hostBundleRecordText(recording.bundle));
    changes.report(recordingMessage(recording));
    return recording;
  };
}

// A checkout's deploy: it stages nothing, so recording is its whole install.
export function recordIfInstall(bundle: string, world: RecordWorld): Recording {
  return changeInstallation(world, (changes) =>
    recordingStep(
      bundle,
      readSessionStatusLine(world.claudeSettings),
      world,
      changes,
    ),
  );
}

export function recordingMessage(recording: Recording): string {
  switch (recording.kind) {
    case "recorded": {
      const { from, command } = recording.statusLine;
      return `Recorded ${recording.bundle} as the host's bundle: the statusLine command in ${from} runs it (${command}).\n`;
    }
    case "no-statusline": {
      const { statusLine } = recording;
      return `Host bundle not recorded: ${
        statusLine.kind === "unset"
          ? `no statusLine is set in ${statusLine.files.userFile} or in the managed settings in ${statusLine.files.managedDir}`
          : `the statusLine in ${statusLine.from} sets no command`
      }.\n`;
    }
    case "declined": {
      const { from, command } = recording.statusLine;
      const { client } = recording;
      return `Host bundle not recorded: ${recording.bundle} is not the install. The statusLine command in ${from} is ${command}, and ${
        client.kind === "named"
          ? `it runs ${client.bundle}`
          : `it names no bundle: it ${client.why}`
      }.\n`;
    }
  }
}
