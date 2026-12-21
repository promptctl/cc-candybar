import { span } from "../proc/launcher.js";
import fs from "node:fs";
import path from "node:path";
import type { SessionStatusLine } from "../claude-settings-read";
import type { InstallTarget } from "./targets";
import { PRINT_BUNDLE_ENV, parseBundleAnswer } from "../cli-flags";
import {
  INHERIT_FROM_OWNER,
  failureText,
  type LaunchResult,
} from "../proc/launcher";
import { regularFileWith } from "../path-search";
import type { InstallWorld } from "./world";

// [LAW:one-source-of-truth] A wrapper or pipeline can stand between a
// statusline command and its client. Run the command to check whether it
// reaches the installed bundle. Its answer cannot select the host.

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
export type StatusLineCheck =
  | {
      readonly kind: "verified";
      readonly bundle: string;
      readonly statusLine: StatusLineCommand;
    }
  | {
      readonly kind: "no-statusline";
      readonly statusLine: Exclude<SessionStatusLine, StatusLineCommand>;
    }
  | {
      readonly kind: "mismatch";
      readonly statusLine: StatusLineCommand;
      readonly installed: string;
      readonly runs: string;
    }
  | {
      readonly kind: "unanswered";
      readonly statusLine: StatusLineCommand;
      readonly why: string;
    };

// Room for a client that starts Node to answer, and an end for a statusline
// that never does.
const ANSWER_TIMEOUT_MS = span(10_000);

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
    args: [],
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

async function checkStatusLine(
  installed: string,
  statusLine: SessionStatusLine,
  world: InstallWorld,
): Promise<StatusLineCheck> {
  if (statusLine.kind !== "command")
    return { kind: "no-statusline", statusLine };
  const client = await askStatusLineClient(statusLine, world);
  if (client.kind === "unanswered")
    return { kind: "unanswered", statusLine, why: client.why };
  return client.bundle === installed
    ? { kind: "verified", bundle: installed, statusLine }
    : { kind: "mismatch", statusLine, installed, runs: client.bundle };
}

export interface ConfiguredTarget {
  readonly target: InstallTarget;
  readonly statusLine: SessionStatusLine;
}

export interface TargetCheck {
  readonly target: InstallTarget;
  readonly check: StatusLineCheck;
}

export async function checkStatusLines(
  installed: string,
  targets: readonly ConfiguredTarget[],
  world: InstallWorld,
): Promise<readonly TargetCheck[]> {
  const checks: TargetCheck[] = [];
  for (const { target, statusLine } of targets)
    checks.push({
      target,
      check: await checkStatusLine(installed, statusLine, world),
    });
  return checks;
}

// [LAW:no-silent-failure] The verified runtime stands even if a configured
// statusline is stale or cannot be identified. Signal the need to fix that
// command without disturbing agents whose commands do work.
export function verificationFailed(checks: readonly TargetCheck[]): boolean {
  return checks.some(
    ({ check }) => check.kind === "unanswered" || check.kind === "mismatch",
  );
}

export function statusLineReport(checks: readonly TargetCheck[]): string {
  return checks.map(targetMessage).join("");
}

function targetMessage({ target, check }: TargetCheck): string {
  const agent = target.agent.displayName;
  const settingsLine = (file: string): string =>
    `  ${target.settingsLabel(file)}  ${file}\n`;
  switch (check.kind) {
    case "verified":
      return (
        `${agent} is configured to use ${check.bundle}\n` +
        settingsLine(check.statusLine.from)
      );
    case "mismatch":
      return (
        `The ${agent} statusline points to a different bundle.\n` +
        `  Installed  ${check.installed}\n` +
        `  Reported   ${check.runs}\n` +
        `  Command    ${check.statusLine.command}\n` +
        settingsLine(check.statusLine.from)
      );
    case "no-statusline":
      return check.statusLine.kind === "unset"
        ? `No ${agent} statusline is configured in ${check.statusLine.searched.join(" or ")}.\n`
        : `No statusline command is configured in ${check.statusLine.from}.\n`;
    case "unanswered":
      return (
        `Could not verify the ${agent} statusline.\n` +
        settingsLine(check.statusLine.from) +
        `  Command   ${check.statusLine.command}\n` +
        `  Reason    ${check.why}\n`
      );
  }
}
