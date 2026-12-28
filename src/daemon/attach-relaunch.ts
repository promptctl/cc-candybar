// A Juiced click sends Ctrl+C in Claude's terminal, then starts the native
// client there. Only the private socket carries the launch plan.
import {
  PREPARE_ATTACH_MS,
  RESTART_MS,
} from "./foundations/request-deadline.js";
import { failureText, span } from "../proc/launcher.js";
import {
  constants,
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  attachLauncherOf,
  attachPreloadOf,
  bunSupervisorOf,
  preloadOption,
} from "../attach-launcher.js";
import { agentOf } from "../agents/registry.js";
import { FRESH_AGENT_UNSET } from "./fresh-agent.js";
import {
  carriedArgs,
  relaunchCommandsOf,
  relaunchOf,
  resumeLineOf,
  startsUnder,
} from "../agents/launch.js";
import { programOn, regularFileWith } from "../path-search.js";
import type { Launcher } from "../proc/launcher.js";
import {
  binDirOf,
  candybarCommandIn,
  packageRootOf,
} from "../package-layout.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { elapsedMs, sleep, type Timekeeper } from "../time.js";
import { runTmuxAsync, type Commands } from "../proc/tmux.js";
import type { TmuxHint } from "../tmux-hint.js";
import { launcherFollows } from "./foundations/protocol.js";
import type { SessionId } from "./foundations/session-id.js";
import { BadVerbArgs } from "./foundations/verb-error.js";
import { diagnosticMessage } from "../utils/describe-value.js";
import type { UndoRelease } from "./launched-sessions.js";
import { recordNamesSession } from "./claude-process.js";
import { restartTarget, type RestartKeys } from "../agents/restart-target.js";
import type { PaneProcess } from "./pane-visibility.js";
import type { SourceEdges } from "./tmux-source-authority.js";

const NATIVE_HANDOFF = "candybar-attach-session-v7";
const ATTACH_SESSION = "attach-session";
// Mirrored in rust-client/src/attach_session.rs by check-protocol.
const HELPER_SAYS = {
  spawned: "spawned",
} as const;

interface Relaunch {
  sid: SessionId;
  pid: number;
  keyboard: string;
  latest(): CheckedRenderRequest | null;
  active(): boolean;
  bundle: string;
  home: string;
  // [LAW:types-are-the-program] The old shell can identify the executable.
  // Only the helper in the destination terminal can supply the environment.
  searchPath: string | undefined;
  launcher: Pick<Launcher, "launch">;
  // Takes the session from any launch holding it, and returns what calls that
  // off.
  release(): UndoRelease;
  // The id the restarted agent's launch goes by, which its environment names
  // and the helper's hold carries.
  launchId: string;
  clock: Timekeeper;
  // Whether a process with this pid still exists.
  alive(pid: number): boolean;
  // Whether a session's agent stands in a tmux pane's foreground.
  sourceEdges: SourceEdges;
  // [LAW:no-ambient-temporal-coupling] Runs the restart in its turn with
  // whatever else acts on the same keys: the pane's own acts, or the one Mac
  // keyboard every terminal outside tmux shares.
  inTurn(keys: RestartKeys, act: () => Promise<void>): Promise<void>;
}
function refuse(reason: string): never {
  throw new BadVerbArgs(reason);
}

function transcriptExists(file: string): boolean {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info === undefined) return false;
  if (!info.isFile()) refuse("The session's transcript is not a regular file");
  return info.size > 0;
}

// The helper's word says it started a program. This report comes from the
// restarted agent's own statusline command in the same terminal.
export function reportsRelaunchedSession(
  req: Pick<CheckedRenderRequest, "hints" | "sighting"> | null,
  sid: SessionId,
  originalPid: number,
  launchId: string,
): boolean {
  return (
    req !== null &&
    !req.hints.ssh &&
    req.hints.launchId === launchId &&
    relaunchOf(agentOf(req.sighting.agent)) !== null &&
    req.sighting.sessionId === sid &&
    req.sighting.pid !== originalPid &&
    req.sighting.pid === req.hints.parentPid &&
    launcherFollows(req.hints)
  );
}

// What pressing a restart's keys came to: the line typed once the agent
// exited, or why the keys stopped. A read on the way gives its output.
interface Stopped {
  readonly ok: false;
  readonly reason: string;
}
type Pressed = { readonly ok: true } | Stopped;
type Read = { readonly ok: true; readonly out: string } | Stopped;
const PRESSED: Pressed = { ok: true };

// [LAW:parse-dont-validate] The process tmux runs as a pane's root, from
// `#{pane_pid} #{pane_tty}`.
function paneProcessOf(display: string): PaneProcess | null {
  const match = /^(\d+) (\/dev\/\S+)$/.exec(display.trim());
  return match ? { pid: Number(match[1]), tty: match[2]! } : null;
}

// [LAW:one-source-of-truth] exception: the keyboard's interrupt loop runs in
// the window helper (bar-window-native/Restart.swift), which posts its own
// keys, so its cadence and its limit are spelled there again.
const INTERRUPT_EVERY_MS = 160;
const INTERRUPT_WITHIN_MS = 8_000;

// [LAW:no-ambient-temporal-coupling] Ctrl+C repeats only while the agent
// runs, so the line typed after it reaches the shell and never the agent's
// prompt. Claude Code exits on the second press. An agent still running when
// the limit passes stops the keys before anything is typed.
export async function interruptUntilExit(
  clock: Timekeeper,
  name: string,
  running: () => boolean,
  interrupt: () => Promise<Pressed>,
  signal?: AbortSignal,
): Promise<Pressed> {
  const began = clock.monotonic();
  while (running()) {
    if (elapsedMs(clock, began) >= INTERRUPT_WITHIN_MS)
      return { ok: false, reason: `${name} did not exit after Ctrl+C` };
    const pressed = await interrupt();
    if (!pressed.ok) return pressed;
    await sleep(
      clock,
      "wait for the agent to exit",
      INTERRUPT_EVERY_MS,
      signal,
    );
  }
  return PRESSED;
}

// Every key names the agent's pane, never tmux's active one. The claude-input
// edge pastes a line into an agent's prompt because an agent reads a fast run
// of keys as a paste and takes the Enter after it as a newline. This line goes
// to the shell once the agent has exited, and a shell reads no paste by its
// timing, so keys carry the line and its Enter.
async function pressInPane(
  launcher: Pick<Launcher, "launch">,
  edges: SourceEdges,
  hint: TmuxHint,
  name: string,
  sid: SessionId,
  pid: number,
  running: () => boolean,
  command: string,
  clock: Timekeeper,
  signal: AbortSignal,
): Promise<Pressed> {
  const tmux = async (commands: Commands): Promise<Read> => {
    const run = await runTmuxAsync(launcher, hint, "terminal.attach", commands);
    return run.kind === "ok"
      ? { ok: true, out: run.stdout }
      : { ok: false, reason: run.reason };
  };
  const display = await tmux([
    ["display", "-p", "-t", hint.pane, "#{pane_pid} #{pane_tty}"],
  ]);
  if (!display.ok) return display;
  const pane = paneProcessOf(display.out);
  if (pane === null)
    return {
      ok: false,
      reason: `tmux reported no process in pane ${hint.pane}`,
    };
  // [LAW:single-enforcer] A Ctrl+C reaches the pane's foreground process
  // group, so the agent must stand in that foreground. The daemon's one bar
  // for that decides: a pane hint that is not the agent's, or an agent
  // suspended behind another program, takes no key.
  // [LAW:no-silent-failure] The edge's reason is the refusal's cause.
  const proof = await edges.inspect(pane, [{ sid, pid }]);
  if (proof.kind === "unknown")
    return {
      ok: false,
      reason: `${name} was not confirmed in the foreground of tmux pane ${hint.pane}: ${proof.reason}`,
    };
  if (proof.sid !== sid)
    return {
      ok: false,
      reason: `tmux pane ${hint.pane} shows another session's ${name}`,
    };
  const interrupt = () =>
    interruptUntilExit(
      clock,
      name,
      running,
      () => tmux([["send-keys", "-t", hint.pane, "C-c"]]),
      signal,
    );
  // With Claude as the pane's command, there is no shell to type into
  // after it exits. Keep this pane until tmux can start the helper in it.
  // An inherited pane-died hook may close or respawn the pane first.
  // Shadow it for this exit only. -o preserves any pane-local hook.
  if (pane.pid === pid) {
    const saved = await tmux([
      ["show-options", "-pqv", "-t", hint.pane, "remain-on-exit"],
      ["set-option", "-po", "-t", hint.pane, "pane-died", ""],
      ["set-option", "-p", "-t", hint.pane, "remain-on-exit", "on"],
    ]);
    if (!saved.ok) return saved;
    const option = saved.out.trim();
    let result: Pressed;
    let restored: Read;
    try {
      const exited = await interrupt();
      // Without -k tmux refuses to replace a running process.
      result = exited.ok
        ? await tmux([["respawn-pane", "-t", hint.pane, command]])
        : exited;
    } finally {
      restored = await tmux([
        ["set-option", "-pu", "-t", hint.pane, "pane-died"],
        option
          ? ["set-option", "-p", "-t", hint.pane, "remain-on-exit", option]
          : ["set-option", "-pu", "-t", hint.pane, "remain-on-exit"],
      ]);
    }
    return restored.ok ? result : restored;
  }
  const exited = await interrupt();
  if (!exited.ok) return exited;
  return tmux([
    ["send-keys", "-t", hint.pane, "-l", command],
    ["send-keys", "-t", hint.pane, "Enter"],
  ]);
}

// The in-terminal helper verifies the connecting daemon PID.
async function contact(
  address: string,
  clock: Timekeeper,
  signal: AbortSignal,
) {
  while (!lstatSync(address, { throwIfNoEntry: false })?.isSocket())
    await sleep(clock, "wait for the terminal helper", 40, signal);
  const socket = createConnection({ path: address, signal });
  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  socket.on("error", () => lines.close());
  const replies = lines[Symbol.asyncIterator]();
  const close = () => {
    lines.close();
    socket.destroy();
  };
  try {
    const greeting = await replies.next();
    if (greeting.done) refuse("The terminal did not identify itself");
    const hello: unknown = JSON.parse(greeting.value);
    if (
      !hello ||
      typeof hello !== "object" ||
      !("protocol" in hello) ||
      hello.protocol !== NATIVE_HANDOFF
    )
      refuse("The terminal did not identify the matching Candybar client");
    return { socket, replies, close };
  } catch (error) {
    close();
    throw error;
  }
}

// The session behind the click, from its latest report.
function source(task: Relaunch) {
  const { sid, pid } = task;
  const expired =
    "This renderer link has expired. Open the renderer picker in the current session.";
  const req = task.latest();
  if (!task.active() || req === null || req.sighting.sessionId !== sid)
    refuse(expired);
  const target = restartTarget(req);
  if (target.kind === "no-driver")
    refuse("This session's agent cannot be relaunched");
  if (target.kind === "unreachable") refuse(target.reason);
  if (target.kind === "elsewhere" || target.pid !== pid) refuse(expired);
  const { agent, keys } = target;
  const { displayName: name } = agent;
  // The session's own process records, from the data directory its
  // environment named at the checkpoint.
  const dir = agentOf(req.sighting.agent).processRecordDir(
    req.sighting.dataDir,
    task.home,
  );
  if (dir === null || !recordNamesSession(dir, pid, sid))
    refuse(`${name}'s live session record no longer matches this click`);
  return { req, agent, keys };
}

// [LAW:no-ambient-temporal-coupling] The turn is chosen from the session's
// report, and the restart reads the report again once its turn has come.
export async function attachRelaunch(task: Relaunch): Promise<void> {
  await task.inTurn(source(task).keys, () => relaunchInTurn(task));
}

async function relaunchInTurn(task: Relaunch): Promise<void> {
  const { sid, pid, launcher, clock, searchPath } = task;
  const { req, agent, keys } = source(task);
  const { displayName: name } = agent;
  const { birth } = agent.launch;
  const { relaunch } = birth;
  const cwd = req.sighting.workspace.projectDir;
  if (
    [cwd, req.sighting.workspace.currentDir].some((dir) =>
      dir.includes(relaunch.managedDirMarker),
    )
  )
    refuse(
      `${name} removes this directory on exit. Start its attached session explicitly.`,
    );
  // A session starts afresh under the id candybar chose, and candybar
  // chooses UUIDs: an id that is not one names no session this restart could
  // start.
  const transcript = req.sighting.transcript?.path;
  if (!transcript || !path.isAbsolute(transcript) || !startsUnder(birth, sid))
    refuse(`${name} has not reported a resumable session and transcript`);
  const hadTranscript = transcriptExists(transcript);
  // [LAW:one-source-of-truth] The line a person types to resume is the one
  // the bar copies: it starts no launch and names none.
  const resumeLine = resumeLineOf(agentOf(req.sighting.agent), req.sighting);
  if (resumeLine === null)
    refuse(`${name} has no resume command for this session`);
  if (!hadTranscript && req.sighting.facts?.context?.currentUsage !== null)
    refuse(
      "The conversation transcript is unavailable. The current session is still open.",
    );
  const binary = programOn(agent.launch.program, searchPath, (f) =>
    regularFileWith(f, constants.X_OK),
  );
  if (!binary) refuse(`Could not locate the session's ${name} executable`);
  const bundle = task.bundle;
  const preload = attachPreloadOf(bundle);
  const root = packageRootOf(bundle);
  const checkoutClient = path.join(binDirOf(root), "cc-candybar-native");
  const helper = regularFileWith(checkoutClient, constants.X_OK)
    ? checkoutClient
    : candybarCommandIn(root);
  const missing = [
    preload,
    attachLauncherOf(bundle),
    bunSupervisorOf(bundle),
  ].find((file) => !regularFileWith(file, constants.R_OK));
  if (missing)
    refuse(
      `Cannot read ${missing}. Reinstall or rebuild cc-candybar before changing renderer.`,
    );
  if (req.sighting.workspace.addedDirs.some((dir) => !path.isAbsolute(dir)))
    refuse(
      `${name} reported an additional working directory that is not absolute`,
    );
  const directory = mkdtempSync("/tmp/candybar-resume-");
  const address = path.join(directory, "launch");
  const client = new AbortController();
  let timeout = clock.after(
    "prepare the session's restart",
    PREPARE_ATTACH_MS,
    () => client.abort(),
  );
  let peer: Awaited<ReturnType<typeof contact>> | undefined;
  let undo: UndoRelease | undefined;
  // [LAW:no-silent-failure] Set once the keyboard has entered the command,
  // until the replacement starts: every failure in between says how to
  // resume. A failure before then says so only if Claude has exited.
  let recovery: string | undefined;
  const owner = String(process.pid);
  const launch = (bin: string, args: string[], budgetMs: number) =>
    launcher.launch({
      bin,
      args,
      cwd: "/",
      environment: {},
      category: "terminal.attach",
      signal: client.signal,
      timeoutMs: span(budgetMs),
    });
  async function native(bin: string, args: string[]) {
    const r = await launch(bin, args, PREPARE_ATTACH_MS);
    if (!r.ok) refuse(failureText(r));
    return r.stdout.trim();
  }

  try {
    const hello: unknown = JSON.parse(
      await native(helper, [ATTACH_SESSION, "--inspect", String(pid)]),
    );
    if (
      !hello ||
      typeof hello !== "object" ||
      !("protocol" in hello) ||
      hello.protocol !== NATIVE_HANDOFF ||
      !("birth" in hello) ||
      typeof hello.birth !== "string" ||
      !("executable" in hello) ||
      typeof hello.executable !== "string" ||
      !("argv" in hello) ||
      !Array.isArray(hello.argv) ||
      !hello.argv.length ||
      !hello.argv.every((v) => typeof v === "string")
    )
      refuse("Could not verify the original launch arguments");
    // Verify the running executable anywhere on PATH. For the restart,
    // use the first match, just as the session's shell would.
    if (
      !programOn(
        agent.launch.program,
        searchPath,
        (file) =>
          regularFileWith(file, constants.X_OK) &&
          realpathSync(file) === hello.executable,
      )
    )
      refuse(
        `The running ${name} executable is no longer on the session's PATH`,
      );
    const carried = carriedArgs(agent, hello.argv);
    if (carried.kind === "refused") refuse(carried.reason);
    const commands = relaunchCommandsOf(
      agent,
      req.sighting.workspace,
      req.sighting.dataDir,
      sid,
      carried.args,
      task.launchId,
    );
    // [LAW:one-source-of-truth] The shell already knows its terminal.
    // Send only the agent's changes, shared by both ways of starting it.
    const plan = JSON.stringify({
      agent: req.sighting.agent,
      program: binary,
      cwd: commands.resume.dir,
      env: [
        ...FRESH_AGENT_UNSET.map((name) => [name, null]),
        ...commands.resume.env,
      ],
      preload: [relaunch.preloadVariable, preloadOption(preload)],
      transcript,
      had_transcript: hadTranscript,
      resume: commands.resume.args,
      start: commands.start.args,
      launch_id: task.launchId,
    });
    // Reading the process arguments took a round trip. Check that the
    // restart still describes the session behind the link.
    const current = source(task).req.sighting;
    if (
      current.workspace.projectDir !== cwd ||
      current.workspace.currentDir !== req.sighting.workspace.currentDir ||
      current.transcript?.path !== transcript ||
      JSON.stringify(current.workspace.addedDirs) !==
        JSON.stringify(req.sighting.workspace.addedDirs)
    )
      refuse(`The ${name} workspace changed. Reopen the renderer picker.`);

    if (!task.active()) {
      refuse("The click expired before relaunch");
    }
    timeout();
    timeout = clock.after("wait for the session's restart", RESTART_MS, () =>
      client.abort(),
    );
    // [LAW:no-ambient-temporal-coupling] Release before the first operation
    // that can stop the old agent. A stale close cannot end the new launch.
    const juiced = path.join(directory, "juiced");
    symlinkSync(helper, juiced);
    undo = task.release();
    // [LAW:one-source-of-truth] The command typed into the terminal is
    // written here, beside the link and the subcommand the helper runs.
    // Each way of pressing keys owns its own deadlines inside the restart's
    // window.
    const command = `${juiced} ${ATTACH_SESSION} ${owner}`;
    const { birth: started } = hello;
    const press = async (): Promise<Pressed> => {
      switch (keys.kind) {
        case "keyboard": {
          const r = await launch(
            task.keyboard,
            ["restart", String(pid), started, owner, command],
            RESTART_MS,
          );
          return r.ok ? PRESSED : { ok: false, reason: failureText(r) };
        }
        case "pane":
          return pressInPane(
            launcher,
            task.sourceEdges,
            keys.hint,
            name,
            sid,
            pid,
            () => task.alive(pid),
            command,
            clock,
            client.signal,
          );
      }
    };
    const pressed = await press();
    // [LAW:one-source-of-truth] Whether Claude exited is read from the
    // process table, whichever way the keys stopped.
    if (!pressed.ok)
      refuse(
        task.alive(pid)
          ? pressed.reason
          : `${pressed.reason}. ${name} has exited. Clear any partial command in its terminal, then run ${resumeLine}`,
      );
    recovery = `Resume the saved session with ${resumeLine}`;
    peer = await contact(address, clock, client.signal);
    const { socket, replies } = peer;
    socket.write(plan + "\n");
    if ((await replies.next()).value !== HELPER_SAYS.spawned)
      refuse(`${name} could not start. Its terminal shows why.`);
    undo = undefined;
    recovery = undefined;
    while (!reportsRelaunchedSession(task.latest(), sid, pid, task.launchId)) {
      if (client.signal.aborted)
        refuse(
          `The terminal has not reported an attached ${name} for session ${sid}. Check that terminal before retrying.`,
        );
      await sleep(
        clock,
        "wait for the restarted session's statusline report",
        100,
      );
    }
  } catch (error) {
    undo?.();
    const failure =
      client.signal.aborted && !(error instanceof BadVerbArgs)
        ? new BadVerbArgs(
            `${name} relaunch timed out. Check the session's terminal before trying again.`,
          )
        : error;
    if (recovery === undefined) throw failure;
    const said = `${diagnosticMessage(failure)} ${recovery}`;
    throw failure instanceof BadVerbArgs
      ? new BadVerbArgs(said)
      : new Error(said, { cause: failure });
  } finally {
    peer?.close();
    timeout();
    rmSync(directory, { force: true, recursive: true });
  }
}
