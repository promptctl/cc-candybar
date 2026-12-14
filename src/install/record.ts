import fs from "node:fs";
import path from "node:path";
import { hostBundleRecordText } from "../daemon/host-bundle";
import { hostBundlePath } from "../daemon/paths";
import type { SessionStatusLine } from "../claude-settings-read";
import { installTargetsFor, targetDisplayFor } from "./targets";
import { PRINT_BUNDLE_ENV, parseBundleAnswer } from "../cli-flags";
import {
  INHERIT_FROM_OWNER,
  failureText,
  type LaunchResult,
} from "../proc/launcher";
import { regularFileWith } from "../path-search";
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
// can read it. An explicit install records the configured runtime, including
// one selected by managed settings. Deploying a checkout only updates the
// record if the configured client selects that checkout.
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

// A staged client is invoked directly, at its installed location. Both entry
// types need Node on PATH. Claude's environment and shell wrappers belong
// only to the separate question of which client its configured command runs.
export async function verifyStagedClient(
  binPath: string,
  distPath: string,
  home: string,
  launcher: InstallWorld["launcher"],
): Promise<void> {
  const result = await launcher.launch({
    bin: binPath,
    cwd: home,
    environment: {
      HOME: home,
      PATH: path.dirname(process.execPath),
      [PRINT_BUNDLE_ENV]: "1",
    },
    stdinInput: "",
    timeoutMs: ANSWER_TIMEOUT_MS,
    category: "install.statusline",
  });
  const failure = (why: string) =>
    new Error(
      `Could not verify the installed statusline client at ${binPath}: ${why}`,
    );
  if (!result.ok) throw failure(failureText(result));
  if (result.exitCode !== 0)
    throw failure(`expected exit code 0, received ${result.exitCode}`);
  const answer = clientAnswer(result);
  if (answer.kind === "unanswered") throw failure(answer.why);
  const expected = fs.realpathSync(distPath);
  if (answer.bundle !== expected)
    throw failure(`named ${answer.bundle}, expected ${expected}`);
}

// [LAW:parse-dont-validate] The client's answer is what the command printed,
// however the command then ended: a wrapper can fail, or hang, after its
// client has answered. How it ended is only the reason there is no answer.
function clientAnswer(r: LaunchResult): ClientAnswer {
  const answer = parseBundleAnswer(r.stdout);
  if (answer.kind === "unanswered")
    return { kind: "unanswered", why: r.ok ? answer.why : failureText(r) };
  try {
    const bundle = fs.realpathSync(answer.bundle);
    return regularFileWith(bundle, fs.constants.R_OK)
      ? { kind: "named", bundle }
      : {
          kind: "unanswered",
          why: `named ${bundle}, which is not a readable file`,
        };
  } catch (error) {
    return {
      kind: "unanswered",
      why:
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? `named ${answer.bundle}, which is not there`
          : `named ${answer.bundle}, which cannot be read: ${String(error)}`,
    };
  }
}

async function recordingOf(
  onlyBundle: string | null,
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
  return onlyBundle === null || client.bundle === fs.realpathSync(onlyBundle)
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
  onlyBundle: string | null,
  statusLine: SessionStatusLine,
  world: InstallWorld,
  changes: InstallChanges,
): Finish<Recording> {
  const record = hostBundlePath(world.host);
  const was = readTextIfPresent(record);
  return async () => {
    const recording = await recordingOf(onlyBundle, statusLine, world);
    if (recording.kind === "recorded")
      changes.writeText(record, was, hostBundleRecordText(recording.bundle));
    return recording;
  };
}

// A checkout's deploy: it stages nothing, so recording is its whole install.
// Checks every configured InstallTarget in order so an Antigravity-only (or
// future CLI-only) setup records its host bundle cleanly too.
export async function recordIfInstall(
  bundle: string,
  world: RecordWorld,
): Promise<Recording> {
  const targets = installTargetsFor(world);
  let effectiveStatusLine: SessionStatusLine | null = null;
  for (const target of targets) {
    const read = target.readCurrentStatusLine();
    if (read !== null && read.kind !== "unset") {
      effectiveStatusLine = read;
      break;
    }
    if (effectiveStatusLine === null && read !== null) {
      effectiveStatusLine = read;
    }
  }
  const statusLine = effectiveStatusLine ?? {
    kind: "unset" as const,
    files: world.claudeSettings,
  };
  const outcome = await changeInstallation(world, async (changes) =>
    recordingStep(bundle, statusLine, world, changes),
  );
  process.stdout.write(
    recordingMessage(
      world.claudeSettings.userFile,
      outcome,
      world.antigravitySettings,
    ),
  );
  return outcome;
}

export function recordingMessage(
  userFile: string,
  recording: Recording,
  antigravityFile?: string,
): string {
  const targets = installTargetsFor({
    host: { home: "" } as InstallWorld["host"],
    launcher: {} as InstallWorld["launcher"],
    probe: {} as InstallWorld["probe"],
    claudeSettings: { userFile, managedDir: "" },
    ...(antigravityFile !== undefined && {
      antigravitySettings: antigravityFile,
    }),
  });
  const display = (file: string) => targetDisplayFor(targets, file);
  const settingsLine = (file: string): string =>
    `  ${display(file).settingsLabel}  ${file}\n`;
  switch (recording.kind) {
    case "recorded":
      return (
        `${display(recording.statusLine.from).hostName} is configured to use ${recording.bundle}\n` +
        settingsLine(recording.statusLine.from)
      );
    case "runs-another":
      return (
        `${display(recording.statusLine.from).hostName} uses a separate installation.\n` +
        `  Runtime   ${recording.runs}\n` +
        `  Command   ${recording.statusLine.command}\n` +
        settingsLine(recording.statusLine.from)
      );
    case "no-statusline":
      return recording.statusLine.kind === "unset"
        ? `No Claude Code statusline is configured in ${recording.statusLine.files.userFile} or ${recording.statusLine.files.managedDir}.\n`
        : `No statusline command is configured in ${recording.statusLine.from}.\n`;
    case "unanswered":
      return (
        `Could not verify the ${display(recording.statusLine.from).hostName} statusline.\n` +
        settingsLine(recording.statusLine.from) +
        `  Command   ${recording.statusLine.command}\n` +
        `  Reason    ${recording.why}\n`
      );
  }
}
