// A Juiced click sends Ctrl+C in the selected Mac terminal, then starts
// the native client there. Only the private socket carries the launch plan.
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
import { sleep, type Timekeeper } from "../time.js";
import { launcherFollows } from "./foundations/protocol.js";
import type { SessionId } from "./foundations/session-id.js";
import { BadVerbArgs } from "./foundations/verb-error.js";
import { diagnosticMessage } from "../utils/describe-value.js";
import type { UndoRelease } from "./launched-sessions.js";
import { recordNamesSession } from "./claude-process.js";
import { restartTarget } from "../agents/restart-target.js";

const NATIVE_HANDOFF = "candybar-attach-session-v6";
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
    const expired =
      "This renderer link has expired. Open the renderer picker in the current session.";
    const req = task.latest();
    if (!task.active() || req === null || req.sighting.sessionId !== sid)
      refuse(expired);
    const target = restartTarget(req);
    if (target.kind === "no-driver")
      refuse("This session's agent cannot be relaunched");
    if (target.kind === "elsewhere" || target.pid !== pid) refuse(expired);
    const { agent } = target;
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
    symlinkSync(helper, path.join(directory, "juiced"));
    undo = task.release();
    // [LAW:one-source-of-truth] The command typed into the terminal is
    // written here, beside the link and the subcommand the helper runs.
    // The keyboard owns its own deadlines inside the restart's window.
    const pressed = await launch(
      task.keyboard,
      [
        "restart",
        String(pid),
        hello.birth,
        owner,
        `${path.join(directory, "juiced")} ${ATTACH_SESSION} ${owner}`,
      ],
      RESTART_MS,
    );
    // [LAW:one-source-of-truth] Whether Claude exited is read from the
    // process table, whichever way the keyboard stopped.
    if (!pressed.ok)
      refuse(
        task.alive(pid)
          ? failureText(pressed)
          : `${failureText(pressed)}. ${name} has exited. Clear any partial command in its terminal, then run ${resumeLine}`,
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
