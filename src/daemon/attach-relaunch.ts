// A session's restart under the attach launcher: it exits by typing in its
// pane and starts again in a prepared pane, inside its agent's own runtime
// with the launcher's preload, from the commands its agent's definition
// builds (relaunchCommandsOf). The steps that differ by agent are facts its
// definition states (AgentRelaunch); the rest is the launcher's.
import {
  PREPARE_ATTACH_MS,
  RESTART_MS,
} from "./foundations/request-deadline.js";
import { span } from "../proc/launcher.js";
import {
  constants,
  lstatSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createConnection } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";
import {
  ATTACH_BUN,
  SUPERVISOR_BUN_FLAGS,
  ATTACHED_PID_VARIABLE,
  attachLauncherOf,
  attachPreloadOf,
  bunSupervisorOf,
  preloadOption,
} from "../attach-launcher.js";
import {
  draftShown,
  promptState,
  refusalFor,
  turnRunning,
} from "../claude-input/prompt-screen.js";
import { agentOf } from "../agents/registry.js";
import {
  carriedArgs,
  relaunchCommandsOf,
  relaunchOf,
  startsUnder,
} from "../agents/launch.js";
import { environmentOf, shellCommandLine } from "../agent-command.js";
import type { ClaudeInputEdge } from "../claude-input/typing.js";
import { executableOn, programOn, regularFileWith } from "../path-search.js";
import type { Launcher } from "../proc/launcher.js";
import {
  binDirOf,
  candybarCommandIn,
  packageRootOf,
} from "../package-layout.js";
import { runTmuxAsync, type Command } from "../proc/tmux.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { sleep, type Timekeeper } from "../time.js";
import { paneHint, paneKey, type TmuxHint } from "../tmux-hint.js";
import { launcherFollows } from "./foundations/protocol.js";
import type { Environment } from "./foundations/session-env.js";
import type { SessionId } from "./foundations/session-id.js";
import { BadVerbArgs } from "./foundations/verb-error.js";
import type { SourceEdges } from "./tmux-source-authority.js";
import type { UndoRelease } from "./launched-sessions.js";
import { recordNamesSession } from "./tmux-source-edge.js";

// How long tmux may take to say whether it can attach a session.
const CAPABILITY_BOUND = span(2000);
// How long a check that Claude starts under the attach launcher may take.
const ATTACH_CHECK_BOUND = span(5000);

const NATIVE_HANDOFF = "candybar-attach-session-v3";

// [LAW:parse-dont-validate] tmux's remain-on-exit, as `show-options` says it.
const REMAIN_ON_EXIT = ["on", "off", "failed"] as const;
type RemainOnExit = (typeof REMAIN_ON_EXIT)[number];
function remainOnExitOf(said: string): RemainOnExit {
  return (
    REMAIN_ON_EXIT.find((value) => value === said) ??
    refuse(`tmux reported remain-on-exit ${JSON.stringify(said)}`)
  );
}

// [LAW:single-enforcer] The attach runtime, decided once from the session's
// environment: the bun it configured, which the version probe carries and the
// supervisor runs with bun's flags, or else node on the session's PATH.
type AttachRuntime =
  | { readonly kind: "bun"; readonly bin: string }
  | { readonly kind: "node"; readonly bin: string };

function attachRuntimeOf(environment: Environment): AttachRuntime {
  const bun = environment[ATTACH_BUN];
  if (bun === undefined) {
    const node = executableOn("node", environment.PATH, (f) =>
      regularFileWith(f, constants.X_OK),
    );
    if (!node) refuse("Could not locate the configured attach runtime");
    return { kind: "node", bin: node };
  }
  if (bun === "") refuse("Could not locate the configured attach runtime");
  return { kind: "bun", bin: bun };
}

// [LAW:one-type-per-behavior] What each runtime kind adds to the version
// probe's environment and to the supervisor's command line.
const RUNTIME_KIND: Record<
  AttachRuntime["kind"],
  {
    readonly flags: readonly string[];
    readonly environment: (bin: string) => Record<string, string>;
  }
> = {
  bun: {
    flags: SUPERVISOR_BUN_FLAGS,
    environment: (bin) => ({ [ATTACH_BUN]: bin }),
  },
  node: { flags: [], environment: () => ({}) },
};

interface Relaunch {
  sid: SessionId;
  pid: number;
  hint: TmuxHint;
  latest(): CheckedRenderRequest | null;
  active(): boolean;
  bundle: string;
  home: string;
  environment: Environment;
  launcher: Pick<Launcher, "launch">;
  // Takes the session from any launch holding it, and returns what calls that
  // off.
  release(): UndoRelease;
  // The id the restarted agent's launch goes by, which its environment names
  // and the helper's hold carries.
  launchId: string;
  input: ClaudeInputEdge;
  sources: SourceEdges;
  clock: Timekeeper;
}
// [LAW:one-source-of-truth] The helper's words on the handoff socket, in
// the order it says them: its pane is prepared, it is starting the agent, the
// agent has spawned. Mirrored in rust-client/src/attach_session.rs.
const HELPER_SAYS = {
  ready: "ready",
  starting: "starting",
  spawned: "spawned",
} as const;

function refuse(reason: string): never {
  throw new BadVerbArgs(reason);
}

function transcriptExists(file: string): boolean {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info === undefined) return false;
  if (!info.isFile()) refuse("The session's transcript is not a regular file");
  return info.size > 0;
}

// Whether a request came from the pane `hint` names.
function fromPane(
  req: Pick<CheckedRenderRequest, "hints">,
  hint: TmuxHint,
): boolean {
  const pane = paneHint(req.hints.tmux);
  return pane !== null && paneKey(pane) === paneKey(hint);
}

// The helper's word says it started a program. This report comes from the
// restarted agent's own statusline command in its new pane.
export function reportsRelaunchedSession(
  req: Pick<CheckedRenderRequest, "hints" | "sighting"> | null,
  sid: SessionId,
  originalPid: number,
  replacement: TmuxHint,
): boolean {
  return (
    req !== null &&
    fromPane(req, replacement) &&
    relaunchOf(agentOf(req.sighting.agent)) !== null &&
    req.sighting.sessionId === sid &&
    req.sighting.pid !== originalPid &&
    req.sighting.pid === req.hints.parentPid &&
    launcherFollows(req.hints)
  );
}

// A prepared pane owns the replacement terminal before the original exits.
// Only session identity and fixed helper arguments cross tmux. Original startup
// options and environment travel in memory over the private per-click socket.
export async function attachRelaunch(task: Relaunch): Promise<void> {
  const { sid, pid, hint, launcher, clock, environment } = task;
  async function tmux(command: Command): Promise<string> {
    const r = await runTmuxAsync(launcher, hint, "lane.tmux", [command]);
    return r.kind === "ok" ? r.stdout.trim() : refuse(r.reason);
  }
  async function source() {
    const req = task.latest();
    if (
      !task.active() ||
      req === null ||
      !fromPane(req, hint) ||
      req.sighting.sessionId !== sid ||
      req.sighting.pid !== pid ||
      req.hints.parentPid !== pid ||
      launcherFollows(req.hints)
    )
      refuse(
        "This renderer link has expired. Open the renderer picker in the current session.",
      );
    const agent = relaunchOf(agentOf(req.sighting.agent));
    if (agent === null) refuse("This session's agent cannot be relaunched");
    const { driver, displayName: name } = agent;
    // The session's own process records, from the data directory its
    // environment named at the checkpoint.
    const dir = agentOf(req.sighting.agent).processRecordDir(
      req.sighting.dataDir,
      task.home,
    );
    if (dir === null || !recordNamesSession(dir, pid, sid))
      refuse(`${name}'s live session record no longer matches this click`);
    const row = await tmux([
      "display-message",
      "-p",
      "-t",
      hint.pane,
      "#{pane_pid}|#{pane_tty}|#{session_id}",
    ]);
    const m = /^(\d+)\|([^|]+)\|(\$\d+)$/.exec(row);
    if (!m) refuse("tmux could not identify the source pane");
    const proof = await task.sources.inspect(
      { pid: Number(m[1]), tty: m[2]! },
      [{ pid, sid }],
    );
    if (proof.kind !== "confirmed" || proof.sid !== sid)
      refuse(`${name} is no longer in the foreground of the selected pane`);
    const read = await task.input.read(hint);
    if (read.kind !== "screen") refuse(read.reason);
    const state = promptState(read.snapshot, driver);
    if (state.kind !== "ready") refuse(refusalFor(state.kind, driver));
    if (
      req.sighting.facts?.activity === "busy" ||
      turnRunning(read.snapshot) ||
      draftShown(read.snapshot)
    )
      refuse(
        "Finish the current turn or save your draft before changing renderer",
      );
    return { req, agent, driver, tmuxSession: m[3]! };
  }
  const { req, agent, driver, tmuxSession } = await source();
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
  const binary = programOn(agent.launch.program, environment.PATH, (f) =>
    regularFileWith(f, constants.X_OK),
  );
  if (!binary) refuse(`Could not locate the session's ${name} executable`);
  const executable = realpathSync(binary);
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
  const capability = await launcher.launch({
    cwd: "/",
    environment: {},
    bin: helper,
    args: ["attach-session", "--capability"],
    category: "lane.tmux",
    timeoutMs: CAPABILITY_BOUND,
  });
  if (!capability.ok || capability.stdout.trim() !== NATIVE_HANDOFF)
    refuse(
      "Automatic relaunch needs the matching Candybar native client. Reinstall the platform package or build the checkout’s native client.",
    );
  if (req.sighting.workspace.addedDirs.some((dir) => !path.isAbsolute(dir)))
    refuse(
      `${name} reported an additional working directory that is not absolute`,
    );
  const option = preloadOption(preload);
  const runtime = attachRuntimeOf(environment);
  const directory = mkdtempSync("/tmp/candybar-resume-");
  const address = path.join(directory, "launch");
  const client = new AbortController();
  let timeout = clock.after(
    "prepare the session's restart",
    PREPARE_ATTACH_MS,
    () => client.abort(),
  );
  try {
    const replacement = await tmux([
      "new-window",
      "-d",
      "-P",
      "-F",
      "#{pane_id}",
      "-t",
      tmuxSession + ":",
      "-c",
      "/",
      "--",
      helper,
      "attach-session",
      directory,
      String(process.pid),
      String(pid),
      executable,
    ]);
    if (!/^%\d+$/.test(replacement))
      refuse("tmux could not prepare a replacement pane");
    const remainOnExit = (value: RemainOnExit) =>
      tmux(["set-option", "-p", "-t", replacement, "remain-on-exit", value]);
    await remainOnExit("off");
    while (!lstatSync(address, { throwIfNoEntry: false })?.isSocket())
      await sleep(clock, "prepare replacement pane", 40, client.signal);
    const socket = createConnection({ path: address, signal: client.signal });
    const lines = createInterface({ input: socket, crlfDelay: Infinity });
    socket.on("error", () => lines.close());
    const replies = lines[Symbol.asyncIterator]();
    try {
      const greeting = await replies.next();
      if (greeting.done) refuse("The replacement pane did not identify itself");
      const hello: unknown = JSON.parse(greeting.value);
      if (hello && typeof hello === "object" && "error" in hello)
        refuse(
          `The running ${name} binary differs from the session’s ${name} on PATH. The session is still open.`,
        );
      if (
        !hello ||
        typeof hello !== "object" ||
        !("protocol" in hello) ||
        hello.protocol !== NATIVE_HANDOFF ||
        !("pane" in hello) ||
        hello.pane !== replacement ||
        !("argv" in hello) ||
        !Array.isArray(hello.argv) ||
        !hello.argv.length ||
        !hello.argv.every((v) => typeof v === "string")
      )
        refuse(
          `The replacement pane could not verify ${name}'s original arguments`,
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
      const probe = await launcher.launch({
        cwd: "/",
        environment: {
          HOME: task.home,
          PATH: environment.PATH ?? "",
          [relaunch.preloadVariable]: option,
          ...RUNTIME_KIND[runtime.kind].environment(runtime.bin),
        },
        bin: executable,
        args: [...relaunch.versionProbe.args],
        category: "lane.tmux",
        timeoutMs: ATTACH_CHECK_BOUND,
      });
      if (!probe.ok || !relaunch.versionProbe.answer.test(probe.stdout))
        refuse(
          `${name} could not start with the installed attach launcher. Check your configured runtime.`,
        );
      const check = await launcher.launch({
        cwd: "/",
        environment: {},
        bin: runtime.bin,
        args: [
          ...RUNTIME_KIND[runtime.kind].flags,
          bunSupervisorOf(bundle),
          "--check",
          executable,
        ],
        category: "lane.tmux",
        timeoutMs: ATTACH_CHECK_BOUND,
      });
      if (!check.ok || check.stdout.trim() !== "supported")
        refuse(
          `The installed statusline adapter does not recognize this ${name} binary. The original session is still open.`,
        );
      // The running session's variables, less those that name it or the
      // process it ran in, with the launcher's preload ahead of any the
      // session had; then the command's own.
      const session: Record<string, string> = {
        ...environment,
        [relaunch.preloadVariable]: [
          option,
          environment[relaunch.preloadVariable],
        ]
          .filter(Boolean)
          .join(" "),
      };
      const sessionVariable = agent.sessionVariables.sessionId;
      for (const key of [
        ...agentOf(req.sighting.agent).spawnedVariables,
        ATTACHED_PID_VARIABLE,
        ...(sessionVariable === null ? [] : [sessionVariable]),
      ])
        delete session[key];
      // [LAW:one-source-of-truth] Both commands start in the session's place
      // with the same variables; they differ only in their arguments.
      socket.write(
        JSON.stringify({
          agent: req.sighting.agent,
          session: sid,
          cwd: commands.resume.dir,
          env: environmentOf(commands.resume, session),
          transcript,
          had_transcript: hadTranscript,
          resume: commands.resume.args,
          start: commands.start.args,
          launch_id: task.launchId,
        }) + "\n",
      );
      if ((await replies.next()).value !== HELPER_SAYS.ready)
        refuse("The replacement pane could not prepare to resume");
      const current = (await source()).req.sighting;
      if (
        current.workspace.projectDir !== cwd ||
        current.workspace.currentDir !== req.sighting.workspace.currentDir ||
        current.transcript?.path !== transcript ||
        JSON.stringify(current.workspace.addedDirs) !==
          JSON.stringify(req.sighting.workspace.addedDirs)
      )
        refuse(`The ${name} workspace changed. Reopen the renderer picker.`);
      if (!task.active()) refuse("The click expired before relaunch");
      // Read before arming, so a value tmux reports that this cannot parse
      // refuses while nothing is armed.
      const kept = remainOnExitOf(
        await tmux([
          "show-options",
          "-A",
          "-p",
          "-v",
          "-t",
          hint.pane,
          "remain-on-exit",
        ]),
      );
      // The helper must own recovery before the first key can reach the agent.
      // Once armed, losing the controller cannot strand an exiting session.
      timeout();
      timeout = clock.after("wait for the session's restart", RESTART_MS, () =>
        client.abort(),
      );
      socket.write("arm\n");
      if ((await replies.next()).value !== "armed")
        refuse("The replacement pane did not arm the handoff");
      if (!task.active()) {
        socket.write("cancel\n");
        refuse("The click expired before relaunch");
      }
      // Startup diagnostics belong to the user's terminal once the agent may exit.
      await remainOnExit(kept);
      // Called off once the replacement keeps its pane on exit. The pane stops
      // keeping it before the helper is told, because a cancelled helper exits,
      // and a pane kept on exit would stay behind as a dead window.
      const abandon = async (reason: string): Promise<never> => {
        await remainOnExit("off");
        socket.write("cancel\n");
        return refuse(reason);
      };
      if (!task.active()) await abandon("The click expired before relaunch");
      // [LAW:no-ambient-temporal-coupling] Released before the exit is
      // typed, so a launch holding the session ends without it however its
      // close and the helper's hold arrive. Until the new agent has spawned,
      // the release is provisional: a restart refused before then gives the
      // session back, to its launch if the old agent runs on, to its end if
      // that agent has exited. Once it spawned, the helper's own hold has it.
      const undo = task.release();
      try {
        const typed = await task.input.type(hint, relaunch.exitLine, driver);
        if (typed.kind === "refused") await abandon(typed.reason);
        if ((await replies.next()).value !== HELPER_SAYS.starting)
          refuse(
            `The prepared pane could not start the replacement ${name} session`,
          );
        // [LAW:one-source-of-truth] A start that failed offers the agent's
        // own resume command for the saved session, so it carries the
        // session's directory, data directory and added ones.
        if ((await replies.next()).value !== HELPER_SAYS.spawned)
          refuse(
            `${name} could not start. Resume the saved session with ${shellCommandLine(commands.resume)}.`,
          );
      } catch (error) {
        undo();
        throw error;
      }
      // A direct-exec source may have closed its window as it exited.
      const swap = await runTmuxAsync(launcher, hint, "lane.tmux", [
        ["swap-pane", "-d", "-s", replacement, "-t", hint.pane],
      ]);
      if (swap.kind !== "ok")
        await tmux([
          "select-window",
          "-t",
          await tmux([
            "display-message",
            "-p",
            "-t",
            replacement,
            "#{window_id}",
          ]),
        ]);
      const nextPane = { ...hint, pane: replacement };
      while (!reportsRelaunchedSession(task.latest(), sid, pid, nextPane)) {
        if (client.signal.aborted)
          refuse(
            `Pane ${replacement} has not reported an attached ${name} for session ${sid}. Check that pane before retrying.`,
          );
        await sleep(
          clock,
          "wait for the restarted session's statusline report",
          100,
        );
      }
    } finally {
      lines.close();
      socket.destroy();
    }
  } catch (error) {
    if (client.signal.aborted && !(error instanceof BadVerbArgs))
      refuse(
        `${name} relaunch timed out. Check the session's pane before trying again.`,
      );
    throw error;
  } finally {
    timeout();
    rmSync(directory, { force: true, recursive: true });
  }
}
