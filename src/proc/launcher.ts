// The launcher's vocabulary: its categories, what a launch is asked and
// answers, and the warnings it reports. The launcher itself is the host's
// (src/proc/launch.ts); the renderer's verbs launch through this port.

import type { Timekeeper } from "../time";
import type { Linked } from "../utils/atomic-write";

// Closed list of subprocess categories. Adding a new spawn site requires
// adding its category here, which forces a code review of the new launch
// pattern. [LAW:no-mode-explosion]: no per-site escape hatch.
export const LAUNCH_CATEGORIES = [
  "git",
  // Forge CLIs (gh / glab) for the PR/MR lookup. A network-bound spawn,
  // separate from "git" so daemon-stats attributes it independently and a
  // future rate limit can target it without throttling local git.
  "forge",
  "user-shell",
  // Earlier daemons recorded a launch for each pane name lookup. Keep the
  // category readable across an upgrade. Control reads share frames.visibility.
  "tmux",
  "click.pbcopy",
  "click.open",
  // A `run` action's program (src/daemon/runs.ts), on a click: one child per
  // click, async, each with its own timeout. Not rate-limited, so a second
  // click on a stepper runs a second move rather than being refused.
  "click.run",
  // Typing a slash command into a session's Claude Code pane
  // (src/claude-input/edge.ts): `read` captures the pane to decide whether it
  // is safe, `type` sends the keys.
  "claude-input.read",
  "claude-input.type",
  // Starting a coding agent in a new tmux window (src/daemon/agent-window.ts):
  // `read` asks which window holds the session's pane and where tmux is,
  // `open` opens the new one beside it, and `discard` deletes the buffer an
  // open tmux refused left behind.
  "agent-window.read",
  "agent-window.open",
  "agent-window.discard",
  // Assembling the URL handler app (src/install/index.ts): sign it, quit the
  // instance a previous install left resident, register the scheme.
  "install.codesign",
  "install.killall",
  "install.lsregister",
  "install.pbcopy",
  "install.open",
  // Verify the installed entry, then ask configured statuslines where they
  // lead after the host bundle has been recorded (src/install/record.ts).
  "install.statusline",
  // An agent's own commands that install and trust candybar's plugin for it
  // (src/install/targets.ts), once per install of that agent's feeder.
  "install.agent-plugin",
  "daemon-spawn",
  // A Muse feeder's delivery through the statusline client
  // (src/muse-feed/index.ts): one spawn per sighting change or heartbeat,
  // paced by its own poll, so no rate limit.
  "muse-feed.client",
  // A shipped feeder, started detached by a launch or an agent's own hook
  // (src/feeder/start.ts): once per start that finds no feeder holding its
  // place, never in the daemon.
  "feeder.spawn",
  // Process start-time fingerprint (`ps -o lstart=`) for socket-lease liveness
  // (process-fingerprint.ts). Spawned at daemon start and during socket
  // arbitration.
  "process-fingerprint",
  // The memory backstop's post-mortem memory attribution (memory-report.ts):
  // `footprint`/`vmmap` on the death path, once per breach, never per render.
  "limits.memory-report",
  // The memory backstop's reading of what macOS charges the daemon
  // (`footprint --noCategories`, memory-report.ts chargeProbe): one a minute,
  // each scheduled only once the last has answered, so no rate limit.
  "limits.charge",
  // `cc-candybar plugin install`'s clone of a plugin's repo
  // (src/plugin-install.ts): two git calls per install, in the CLI's own
  // process, apart from the daemon's per-render "git".
  "plugin.git",
  // One shared tmux control client per socket for visibility, session
  // names and managed pane discovery (tmux-server-observer.ts).
  "frames.visibility",
  // `cc-candybar bar-pane` (src/bar-pane), in its own process: where the
  // session's pane sits, twice a second, and the pane's height when the frame's
  // changes. Never in the daemon.
  "bar-pane.tmux",
  // Read the original launch and send the restart keystrokes on a Juiced click.
  "terminal.attach",
  // The host lifecycle of a tmux bar pane.
  "lane.tmux",
  // A renderer's own process (src/daemon/renderer-process.ts): one channel at
  // a time, started as its daemon arms and again after one ends, paced by the
  // supervisor's backoff, so no rate limit.
  "renderer",
  // The launcher's lifeline (below): one per launcher that launches, and one
  // more each time a lost one is replaced. Metered for its spawn alone, so
  // every replacement counts in daemon-stats.
  "lifeline",
  "tmux-status-migration",
  // `cc-candybar launch` (src/agent-launch): the coding agent a person starts
  // under the bar, once per command, on their terminal. Never in the daemon.
  "agent.launch",
] as const;

export type LaunchCategory = (typeof LAUNCH_CATEGORIES)[number];

// [LAW:types-are-the-program] Inheriting from the launcher's owner is a
// caller's explicit choice. An empty supplied environment stays empty.
export const INHERIT_FROM_OWNER = Symbol("inherit from launcher owner");
export interface LaunchContext {
  readonly cwd: string | typeof INHERIT_FROM_OWNER;
  readonly environment:
    | Readonly<Record<string, string>>
    | typeof INHERIT_FROM_OWNER;
}
export const OWNER_CONTEXT = Object.freeze({
  cwd: INHERIT_FROM_OWNER,
  environment: INHERIT_FROM_OWNER,
} as const);

// [LAW:parse-dont-validate] A launch's bound: a positive, finite number of
// milliseconds, made only by `span`, which throws where a bound is defined.
// [LAW:one-source-of-truth] The launcher enforces the bound, so it names it in
// the timeout's error; callers never spell it from a constant of their own.
declare const SPAN: unique symbol;
export type Span = number & { readonly [SPAN]: true };
export function span(ms: number): Span {
  if (!(ms > 0 && ms < Infinity))
    throw new RangeError(`a launch bound must be a positive span: ${ms}`);
  // [LAW:types-are-the-program] exception: the brand's one constructor.
  return ms as Span;
}

export interface LaunchOpts extends LaunchContext {
  bin: string;
  args: readonly string[];
  // Set over the environment the child starts from, as given; null unsets.
  envOverlay?: Readonly<Record<string, string | null>>;
  // Absent: the launch runs until it ends.
  timeoutMs?: Span;
  stdinInput?: string | Buffer;
  category: LaunchCategory;
}

// [LAW:types-are-the-program] Cancellation exists only where a frame is
// alive to observe it: `launch`. An orphan and a job outlive the caller that
// started them, so the option is unrepresentable there rather than ignored.
export interface AsyncLaunchOpts extends LaunchOpts {
  // The caller's cancellation: aborting it terminates the child (and its
  // group); the result is `reason: "aborted"` once the child is reaped.
  signal?: AbortSignal;
}

// [LAW:types-are-the-program] A child given the terminal: it runs in its
// starter's own process group, which the terminal's foreground holds, so what
// a person types and the terminal's signals (interrupt, suspend, resize) reach
// it as if started alone. Its streams are the starter's own, so nothing
// captures its output and nothing times it out.
export type ForegroundOpts = Pick<
  LaunchOpts,
  "cwd" | "environment" | "envOverlay" | "bin" | "category"
> & { readonly args: readonly string[] };

// [LAW:types-are-the-program] How a foreground child ended: it exited with a
// code, or a signal ended it. Exactly one, so its status is total.
export type ForegroundEnd =
  | { readonly kind: "exit"; readonly code: number }
  | { readonly kind: "signal"; readonly signal: NodeJS.Signals };

// [LAW:types-are-the-program] Why a child never started, as the OS's refusal
// means it: no program by that name, a program found that cannot run, a
// working directory that is not there, one that is there and refuses entry,
// or another failure the OS worded. The cause is the fact; its words are
// `spawnFailureText`'s (src/proc/launch.ts).
export type SpawnFailure =
  | { readonly kind: "not-found"; readonly program: string }
  | {
      readonly kind: "not-runnable";
      readonly program: string;
      readonly code: string;
    }
  | {
      readonly kind: "no-directory";
      readonly dir: string;
      readonly problem: "does not exist" | "is not a directory";
    }
  | {
      readonly kind: "directory-denied";
      readonly dir: string;
      // The errno the OS refused entry with (EACCES, EPERM).
      readonly code: string;
    }
  | { readonly kind: "failed"; readonly message: string };

// [LAW:types-are-the-program] A foreground start: the running child, the
// launcher declining to start one (its owner closed, its category's interval),
// or the OS refusing it, with why.
export type ForegroundStart =
  | {
      readonly kind: "started";
      readonly pid: number;
      readonly ended: Promise<ForegroundEnd>;
      signal(sig: NodeJS.Signals): void;
    }
  | { readonly kind: "declined"; readonly error: string }
  | {
      readonly kind: "failed";
      readonly failure: SpawnFailure;
      readonly error: string;
    };

// [LAW:single-enforcer] The one rule for a variable set over an environment:
// a value sets it, null unsets it. A launch's overlay and an agent command's
// variables (src/agent-command.ts) both apply through here.
export function overlaid<V extends string | undefined>(
  base: Readonly<Record<string, V>>,
  overlay: Iterable<readonly [name: string, value: string | null]>,
): Record<string, V | string> {
  const env: Record<string, V | string> = { ...base };
  for (const [name, value] of overlay)
    if (value === null) delete env[name];
    else env[name] = value;
  return env;
}

// Fixed tools get a launcher already bound to the context their caller owns.
export interface ContextualLauncher {
  readonly launch: (
    opts: Omit<AsyncLaunchOpts, keyof LaunchContext>,
  ) => Promise<LaunchResult>;
}
export function launcherIn(
  launcher: Pick<Launcher, "launch">,
  context: LaunchContext,
): ContextualLauncher {
  return { launch: (opts) => launcher.launch({ ...opts, ...context }) };
}

export type LaunchResult =
  | { ok: true; stdout: string; stderr: string; exitCode: number | null }
  | {
      ok: false;
      // [LAW:one-type-per-behavior] Distinct termination causes get distinct
      // tags so callers + stats can attribute correctly. "timeout" means the
      // local timer fired; "aborted" means the caller's `signal` or the launch
      // scope's fired;
      // "signal" means the OS or external killer ended the child for some
      // other reason (SIGKILL/SIGINT/SIGPIPE/SIGHUP/...); "non-zero" is a
      // clean exit with a non-zero code; "rate-limited" means the primitive refused to
      // spawn because the per-category minimum interval was not yet elapsed
      // — no child process was launched. "signal-refused" means the OS
      // refused the termination signal (EPERM: the child changed its real
      // uid), so the child is NOT reaped; `error` carries the errno.
      // "output-limit" means a stream passed MAX_CAPTURED_BYTES: the child was
      // terminated and `stdout`/`stderr` hold the first MAX_CAPTURED_BYTES of
      // it, so a truncated capture is never an `ok` one. "pipe-error" means
      // a stream failed to read while the launch ran: the child was
      // terminated, for the same reason, and `error` carries the stream's.
      reason:
        | "timeout"
        | "aborted"
        | "signal"
        | "non-zero"
        | "rate-limited"
        | "signal-refused"
        | "output-limit"
        | "pipe-error";
      stdout: string;
      stderr: string;
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      error?: string;
    }
  // [LAW:types-are-the-program] A failure before the child started, with why
  // as a value (SpawnFailure) and as the text a person reads.
  | {
      ok: false;
      reason: "spawn-error";
      failure: SpawnFailure;
      stdout: string;
      stderr: string;
      exitCode: null;
      signal: null;
      error: string;
    };

export type Failed = Extract<LaunchResult, { ok: false }>;

// [LAW:types-are-the-program] A launch the caller talks to for as long as it
// lives: what it writes on stdout and stderr is heard as it comes, never
// captured, so it has no output bound; its stdin stays open for the caller.
export interface ChannelOpts extends Omit<AsyncLaunchOpts, "stdinInput"> {
  readonly heard: {
    readonly stdout: (text: string) => void;
    // The last stdout bytes have been heard, independently of child exit.
    readonly stdoutClosed?: () => void;
    readonly stderr: (text: string) => void;
  };
}

export interface Channel {
  // The child's pid, null when its spawn failed.
  readonly pid: number | null;
  // Writes to its stdin; nothing once its stdin has closed.
  write(text: string): void;
  // Closes its stdin.
  end(): void;
  // How it ended, once its child is gone. Its pipes may close after that,
  // never holding this back (a descendant can keep them open), so what it
  // said last can be heard after this resolves. Its streams are empty:
  // everything it said is heard.
  readonly ended: Promise<LaunchResult>;
}

// [LAW:single-enforcer] Why a launch failed, said one way for every caller.
export function whyFailed(r: Failed): string {
  switch (r.reason) {
    case "non-zero":
      return `exited with code ${r.exitCode}`;
    case "signal":
      return `killed by ${r.signal ?? "a signal"}`;
    // These are whole sentences: the launcher wrote them.
    case "timeout":
    case "output-limit":
    case "rate-limited":
    case "pipe-error":
    case "spawn-error":
      return r.error ?? r.reason;
    default:
      return r.error === undefined ? r.reason : `${r.reason}: ${r.error}`;
  }
}

// What a child said, on one bounded line. A tool's error may come first (git's
// `fatal:` before its hints, `ps`'s complaint before its usage) or last (a
// traceback, a prompt), so the first and last lines stand for the rest; each is
// clipped by code point. Bounded here because the failure is held and drawn
// whole: the bar's ⚠ cell is the only place it shows.
const SAID_LINE_CHARS = 200;

const clipped = (line: string): string => {
  const kept: string[] = [];
  for (const ch of line) {
    if (kept.length === SAID_LINE_CHARS) return `${kept.join("")}…`;
    kept.push(ch);
  }
  return line;
};

export function saidBy(r: Failed, text: string): string {
  // A flood's output is the flood, and a failed pipe's was cut short: those
  // say why alone.
  if (r.reason === "output-limit" || r.reason === "pipe-error") return "";
  const t = text.trim();
  const firstEnd = t.search(/[\r\n]/);
  if (firstEnd === -1) return clipped(t);
  const lastStart = Math.max(t.lastIndexOf("\n"), t.lastIndexOf("\r")) + 1;
  return `${clipped(t.slice(0, firstEnd).trim())} … ${clipped(t.slice(lastStart).trim())}`;
}

// [LAW:no-silent-failure] Why, and what the child said about it.
export function failureText(r: Failed, where = ""): string {
  const said = saidBy(r, r.stderr);
  return `${whyFailed(r)}${where}${said === "" ? "" : `: ${said}`}`;
}

// A launch that started nothing. It always says why, so a form with no
// `LaunchResult` to return still carries the reason rather than guessing one.
export type Refusal = Extract<LaunchResult, { ok: false }> & { error: string };

export interface LifelineWarning {
  readonly kind: "lifeline";
  readonly message: string;
}

// What the launcher reports as it happens: each change in whether what it
// launches dies with it, each pipe event and a refused escalation of an
// unreleased job. The owner chooses how the diagnostic is presented.
export type WarningChange =
  | { readonly kind: "lifeline"; readonly fault: string | null }
  | { readonly kind: "launch-pipes"; readonly text: string }
  | { readonly kind: "job-signal-refused"; readonly error: Error };

// --- the job ---
//
// [LAW:types-are-the-program] A job outlives the process that launched it and
// still has an answer to "how did it end": its stdout, its stderr and its
// verdict are files, so a launcher that dies costs it nothing (no pipe leads
// back to the launcher for a write to fail on with SIGPIPE), and whoever reads
// the files afterwards learns the end. A `/bin/sh` wraps the program to write
// the verdict, because the program's parent is the one process that hears its
// exit, and that parent must outlive the launcher.
//
// The sh waits on a start gate: a line on stdin, from a pipe only the
// launcher holds. The launcher records the job first and then opens the gate,
// so a launcher that dies before recording it gives the sh EOF instead of a
// line, and the program never runs. Whatever a record says about a job, the
// program ran only if that record existed first.
//
// The verdict is claimed, never overwritten: each writer stages its own file
// and links it to the status path, and the link fails if the path exists. The
// first verdict wins, so a deadline that ends the job cannot overwrite an exit
// that landed first, nor an exit a deadline that landed first.

// [LAW:one-source-of-truth] How a job ended, and the one spelling of it on
// disk: the sh writes `exit <code>`, and an end the launcher imposes writes
// `timeout`.
export type JobEnd =
  | { readonly kind: "exit"; readonly code: number }
  | { readonly kind: "timeout" };

export interface JobFiles {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: string;
}

export type JobLaunch =
  | {
      readonly ok: true;
      // Leads the job's process group, as every launched child does.
      readonly pid: number;
      // The launcher owns an unopened gate. Release transfers ownership and
      // starts the program, which can then outlive the launcher.
      release(): void;
      // Closes the gate unopened: the sh exits, and the program never runs.
      withdraw(): void;
    }
  // [LAW:one-source-of-truth] The refusal's own reason, as `launch` reports it.
  | {
      readonly ok: false;
      readonly reason: Refusal["reason"];
      readonly error: string;
    };

// What `endJob` did: whether the launcher's verdict was published, or one that
// landed first was taken in its place, or none could land, its directory gone;
// and
// whether the group took the SIGTERM. Only a group that took it gets the SIGKILL,
// since an id that answered nothing may no longer be the job's by the grace's end.
// `leftover` is the verdict's staged file that would not go, for the log.
export interface JobEnding {
  readonly verdict: Linked["outcome"] | "gone";
  readonly signalled: boolean;
  readonly leftover: string | null;
}

// A detached successor and its parent can exchange startup information
// privately until either end disconnects. Neither owns the other's lifetime.
export interface DetachedPeer {
  readonly pid?: number;
  readonly connected: boolean;
  once(event: "message", heard: (message: unknown) => void): void;
  once(event: "disconnect", lost: () => void): void;
  send(message: object, sent: (error: Error | null) => void): void;
  disconnect(): void;
}

// [LAW:one-type-per-behavior] One owner's launches. Each form is one lifetime
// (the header), and all of them cross the owner's gate and report to its stats.
export interface Launcher {
  // The machine's clock, which its children live on: a caller that waits on a
  // launched child's own progress waits by this one, never by a held daemon's.
  readonly clock: Timekeeper;
  launch(opts: AsyncLaunchOpts): Promise<LaunchResult>;
  launchChannel(opts: ChannelOpts): Channel;
  launchDetachedSync(
    opts: LaunchOpts,
    connected?: (child: DetachedPeer) => void,
  ): LaunchResult;
  launchJobSync(opts: LaunchOpts, files: JobFiles): JobLaunch;
  // Starts a child on the terminal, settling once it has started or could
  // not. It dies with nothing but its own end, a signal sent to it, or its
  // owner's close: no lifeline holds it, since it belongs to the person's
  // job, whose terminal ends it.
  launchForeground(opts: ForegroundOpts): Promise<ForegroundStart>;
  // Whether anything of the job's process group the launcher can still signal is
  // running. The group outlives its leader while the program runs, so a sh killed
  // on its own does not read as an ended job.
  jobGroupAlive(pid: number): boolean;
  // Ends a job's group with the timeout's own escalation, and gives it a verdict
  // of the launcher's unless its own landed first or its status directory is
  // gone. A signal is sent in every case, a refused verdict included: the
  // caller proved the group the job's (see `endJob`).
  endJob(pid: number, status: string, end: JobEnd): JobEnding;
  // What the launcher stands behind now: the lifeline's fault while it stands.
  standing(): LifelineWarning | null;
}
