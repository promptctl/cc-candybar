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
  ATTACHED_PID_VARIABLE,
  attachLauncherOf,
  attachPreloadOf,
  bunSupervisorOf,
  preloadOption,
} from "../attach-launcher.js";
import { AGENT_SPAWN_VARIABLES, agentOf } from "../agents/registry.js";
import {
  carriedArgs,
  relaunchCommandsOf,
  relaunchOf,
  startsUnder,
} from "../agents/launch.js";
import { shellCommandLine } from "../agent-command.js";
import { programOn, regularFileWith } from "../path-search.js";
import type { Launcher } from "../proc/launcher.js";
import {
  binDirOf,
  candybarCommandIn,
  packageRootOf,
} from "../package-layout.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { sleep, type Timekeeper } from "../time.js";
import { runTmuxAsync, type Commands } from "../proc/tmux.js";
import { restartKeysOf, type TmuxHint, type TmuxState } from "../tmux-hint.js";
import { launcherFollows } from "./foundations/protocol.js";
import type { SessionId } from "./foundations/session-id.js";
import { BadVerbArgs } from "./foundations/verb-error.js";
import type { UndoRelease } from "./launched-sessions.js";
import { recordNamesSession } from "./claude-process.js";

const NATIVE_HANDOFF = "candybar-attach-session-v6";
// Mirrored in rust-client/src/attach_session.rs by check-protocol.
const HELPER_SAYS = {
  spawned: "spawned",
} as const;

// [LAW:types-are-the-program] Where a restart's keys reach Claude: its own
// tmux pane, addressed by id, along with whether the selected process still
// runs, or the macOS window helper, which types into the terminal in front.
export type RestartTerminal =
  | {
      readonly kind: "pane";
      readonly hint: TmuxHint;
      readonly running: () => boolean;
    }
  | { readonly kind: "keyboard"; readonly helper: string };

// The route for a session's tmux, from the one choice the bar's offer of the
// restart also reads.
export function restartTerminalOf(
  tmux: TmuxState,
  keyboard: string,
  running: () => boolean,
): RestartTerminal {
  const keys = restartKeysOf(tmux);
  switch (keys.kind) {
    case "keyboard":
      return { kind: "keyboard", helper: keyboard };
    case "pane":
      return { kind: "pane", hint: keys.hint, running };
    case "refused":
      return refuse(keys.reason);
  }
}

interface Relaunch {
  sid: SessionId;
  pid: number;
  terminal: RestartTerminal;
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
}
function refuse(reason: string): never {
  throw new BadVerbArgs(reason);
}

// [LAW:single-enforcer] The one wording for a click whose session no longer
// reports the process the click was drawn for.
export function linkExpired(): never {
  refuse(
    "This renderer link has expired. Open the renderer picker in the current session.",
  );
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

// [LAW:one-source-of-truth] exception: the keyboard's interrupt loop runs in
// the window helper (bar-window-native/Restart.swift), which posts its own
// keys, so its cadence and its limit are spelled there again: Ctrl+C every
// 160 ms, giving up after 8 s. Claude Code exits on the second press.
const INTERRUPT_EVERY_MS = 160;
const INTERRUPTS = 50;

// [LAW:no-ambient-temporal-coupling] Ctrl+C repeats only while the selected
// process runs, so a line typed after it reaches the shell and never the
// agent's prompt. An agent that outlasts every press is refused by name
// before anything is typed.
export async function interruptUntilExit(
  name: string,
  running: () => boolean,
  interrupt: () => Promise<void>,
  wait: () => Promise<void>,
): Promise<void> {
  for (let pressed = 0; running(); pressed += 1) {
    if (pressed === INTERRUPTS) refuse(`${name} did not exit after Ctrl+C`);
    await interrupt();
    await wait();
  }
}

// Every key names Claude's pane, never tmux's active one.
// [LAW:one-source-of-truth] exception: the claude-input edge types into an
// agent's prompt. It reads the pane for a prompt ready to take the line, and
// limits typing per click. This line goes to the shell once the agent has
// exited, where no agent prompt is drawn, and a line refused or swallowed
// there would leave the agent stopped with nothing typed. A shell does not
// read a paste by its timing, so keys carry the line and its Enter.
async function restartInPane(
  launcher: Pick<Launcher, "launch">,
  name: string,
  hint: TmuxHint,
  running: () => boolean,
  command: string,
  clock: Timekeeper,
  signal: AbortSignal,
): Promise<void> {
  const keys = async (commands: Commands) => {
    const run = await runTmuxAsync(launcher, hint, "terminal.attach", commands);
    if (run.kind !== "ok") refuse(run.reason);
  };
  await interruptUntilExit(
    name,
    running,
    () => keys([["send-keys", "-t", hint.pane, "C-c"]]),
    () => sleep(clock, "wait for Claude to exit", INTERRUPT_EVERY_MS, signal),
  );
  await keys([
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

export async function attachRelaunch(task: Relaunch): Promise<void> {
  const { sid, pid, launcher, clock, searchPath } = task;
  function source() {
    const req = task.latest();
    if (
      !task.active() ||
      req === null ||
      req.hints.ssh ||
      req.sighting.sessionId !== sid ||
      req.sighting.pid !== pid ||
      req.hints.parentPid !== pid ||
      launcherFollows(req.hints)
    )
      linkExpired();
    const agent = relaunchOf(agentOf(req.sighting.agent));
    if (agent === null) refuse("This session's agent cannot be relaunched");
    const { displayName: name } = agent;
    // The session's own process records, from the data directory its
    // environment named at the checkpoint.
    const dir = agentOf(req.sighting.agent).processRecordDir(
      req.sighting.dataDir,
      task.home,
    );
    if (dir === null || !recordNamesSession(dir, pid, sid))
      refuse(`${name}'s live session record no longer matches this click`);
    return { req, agent };
  }
  const { req, agent } = source();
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
  const owner = String(process.pid);
  async function native(bin: string, args: string[]) {
    const r = await launcher.launch({
      bin,
      args,
      cwd: "/",
      environment: {},
      category: "terminal.attach",
      signal: client.signal,
      timeoutMs: span(PREPARE_ATTACH_MS),
    });
    if (!r.ok) refuse(failureText(r));
    return r.stdout.trim();
  }

  try {
    const hello: unknown = JSON.parse(
      await native(helper, ["attach-session", "--inspect", String(pid)]),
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
    const clear = [...AGENT_SPAWN_VARIABLES, ATTACHED_PID_VARIABLE];
    const plan = JSON.stringify({
      agent: req.sighting.agent,
      program: binary,
      session: sid,
      cwd: commands.resume.dir,
      env: [...clear.map((name) => [name, null]), ...commands.resume.env],
      preload: [relaunch.preloadVariable, preloadOption(preload)],
      transcript,
      had_transcript: hadTranscript,
      resume: commands.resume.args,
      start: commands.start.args,
      launch_id: task.launchId,
    });
    // Reading the process arguments took a round trip. Check that the
    // restart still describes the session behind the link.
    const current = source().req.sighting;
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
    const { terminal } = task;
    // [LAW:one-source-of-truth] exception: the window helper spells this
    // line again for the keyboard (bar-window-native/Restart.swift). It is
    // handed the directory and owner, never a line to type, so that it checks
    // both before typing anything.
    await (terminal.kind === "pane"
      ? restartInPane(
          launcher,
          name,
          terminal.hint,
          terminal.running,
          `${juiced} attach-session ${owner}`,
          clock,
          client.signal,
        )
      : native(terminal.helper, [
          "restart",
          String(pid),
          hello.birth,
          directory,
          owner,
        ]));
    peer = await contact(address, clock, client.signal);
    const { socket, replies } = peer;
    socket.write(plan + "\n");
    // [LAW:one-source-of-truth] A start that failed offers the agent's
    // own resume command for the saved session, so it carries the
    // session's directory, data directory and added ones.
    if ((await replies.next()).value !== HELPER_SAYS.spawned)
      refuse(
        `${name} could not start. Resume the saved session with ${shellCommandLine(commands.resume)}.`,
      );
    undo = undefined;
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
    if (client.signal.aborted && !(error instanceof BadVerbArgs))
      refuse(
        `${name} relaunch timed out. Check the session's terminal before trying again.`,
      );
    throw error;
  } finally {
    peer?.close();
    timeout();
    rmSync(directory, { force: true, recursive: true });
  }
}
