// Claude Code's relaunch under the attach launcher: its session exits by
// typing in its pane and resumes in a prepared pane, inside Claude Code's own
// runtime with the launcher's preload. Every step is Claude Code's (its
// process records, its executable and version, its arguments and session
// variables), so an agent's definition allows it with a flag rather than
// supplying steps: no other agent's relaunch would share them.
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
import { agentOf, relaunchDriverOf } from "../agents/registry.js";
import { launchableOf, resumeCommandOf } from "../agents/launch.js";
import { shellCommandLine } from "../agent-command.js";
import { slashLine } from "../claude-input/slash-line.js";
import type { ClaudeInputEdge } from "../claude-input/typing.js";
import { executableOn, regularFileWith } from "../path-search.js";
import type { Launcher } from "../proc/launcher.js";
import { packageRootOf } from "./build-currency.js";
import { runTmuxAsync, type Command } from "../proc/tmux.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import { sleep, type Timekeeper } from "../time.js";
import { paneHint, paneKey, type TmuxHint } from "../tmux-hint.js";
import { relaunchArgs } from "./claude-relaunch.js";
import { launcherFollows } from "./foundations/protocol.js";
import type { Environment } from "./foundations/session-env.js";
import type { SessionId } from "./foundations/session-id.js";
import { BadVerbArgs } from "./foundations/verb-error.js";
import type { SourceEdges } from "./tmux-source-authority.js";
import { claudeSessionMatches } from "./tmux-source-edge.js";

// How long tmux may take to say whether it can attach a session.
const CAPABILITY_BOUND = span(2000);
// How long a check that Claude starts under the attach launcher may take.
const ATTACH_CHECK_BOUND = span(5000);

const NATIVE_HANDOFF = "candybar-attach-session-v2";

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
  input: ClaudeInputEdge;
  sources: SourceEdges;
  clock: Timekeeper;
}
function refuse(reason: string): never {
  throw new BadVerbArgs(reason);
}

function transcriptExists(file: string): boolean {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info === undefined) return false;
  if (!info.isFile()) refuse("Claude's transcript is not a regular file");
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

// An exec acknowledgement says the helper started a program. This report
// comes from the resumed Claude's own statusline command in its new pane.
export function reportsAttachedClaude(
  req: Pick<CheckedRenderRequest, "hints" | "sighting"> | null,
  sid: SessionId,
  originalPid: number,
  replacement: TmuxHint,
): boolean {
  return (
    req !== null &&
    fromPane(req, replacement) &&
    relaunchDriverOf(req.sighting.agent) !== null &&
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
    const driver = relaunchDriverOf(req.sighting.agent);
    if (driver === null) refuse("This session's agent cannot be relaunched");
    // The session's own process records, from the data directory its
    // environment named at the checkpoint.
    const dir = agentOf(req.sighting.agent).processRecordDir(
      req.sighting.dataDir,
      task.home,
    );
    if (dir === null || !claudeSessionMatches(dir, pid, sid))
      refuse("Claude's live session record no longer matches this click");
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
      refuse("Claude is no longer in the foreground of the selected pane");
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
    return { req, driver, tmuxSession: m[3]! };
  }
  const { req, driver, tmuxSession } = await source();
  const cwd = req.sighting.workspace.projectDir;
  if (
    [cwd, req.sighting.workspace.currentDir].some((dir) =>
      dir.includes("/.claude/worktrees/"),
    )
  )
    refuse(
      "Claude manages this worktree on exit. Start its attached session explicitly.",
    );
  const transcript = req.sighting.transcript?.path;
  if (
    !transcript ||
    !path.isAbsolute(transcript) ||
    path.basename(transcript) !== sid + ".jsonl" ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sid)
  )
    refuse("Claude has not reported a resumable session and transcript");
  const hadTranscript = transcriptExists(transcript);
  if (!hadTranscript && req.sighting.facts?.context?.currentUsage !== null)
    refuse(
      "The conversation transcript is unavailable. The current session is still open.",
    );
  const binary = executableOn("claude", environment.PATH, (f) =>
    regularFileWith(f, constants.X_OK),
  );
  if (!binary) refuse("Could not locate the session's Claude executable");
  const executable = realpathSync(binary);
  const bundle = task.bundle;
  const preload = attachPreloadOf(bundle);
  const bin = path.join(packageRootOf(bundle), "bin");
  const checkoutClient = path.join(bin, "cc-candybar-native");
  const helper = regularFileWith(checkoutClient, constants.X_OK)
    ? checkoutClient
    : path.join(bin, "cc-candybar");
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
  const extra = req.sighting.workspace.addedDirs;
  if (extra.some((dir) => !path.isAbsolute(dir)))
    refuse(
      "Claude reported an additional working directory that is not absolute",
    );
  const option = preloadOption(preload);
  const runtime = attachRuntimeOf(environment);
  const directory = mkdtempSync("/tmp/candybar-resume-");
  const address = path.join(directory, "launch");
  const client = new AbortController();
  let timeout = clock.after("prepare Claude resume", 16000, () =>
    client.abort(),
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
          "The running Claude binary differs from the session’s Claude on PATH. The session is still open.",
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
          "The replacement pane could not verify Claude's original arguments",
        );
      const carried = relaunchArgs(hello.argv);
      if (carried.kind === "refused") refuse(carried.reason);
      const probe = await launcher.launch({
        cwd: "/",
        environment: {
          HOME: task.home,
          PATH: environment.PATH ?? "",
          BUN_OPTIONS: option,
          ...RUNTIME_KIND[runtime.kind].environment(runtime.bin),
        },
        bin: executable,
        args: ["--print", "--version"],
        category: "lane.tmux",
        timeoutMs: ATTACH_CHECK_BOUND,
      });
      if (!probe.ok || !/^\d+\.\d+\.\d+.*Claude Code/m.test(probe.stdout))
        refuse(
          "Claude could not start with the installed attach launcher. Check your configured runtime.",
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
          "The installed statusline adapter does not recognize this Claude binary. The original session is still open.",
        );
      const env = {
        ...environment,
        BUN_OPTIONS: [option, environment.BUN_OPTIONS]
          .filter(Boolean)
          .join(" "),
      };
      for (const key of [
        "BUN_BE_BUN",
        ATTACHED_PID_VARIABLE,
        "CLAUDECODE",
        "CLAUDE_CODE_SESSION_ID",
      ])
        delete (env as Record<string, string>)[key];
      socket.write(
        JSON.stringify({
          cwd,
          env,
          session: sid,
          transcript,
          had_transcript: hadTranscript,
          args: [
            ...carried.args,
            ...(extra.length ? ["--add-dir", ...extra] : []),
          ],
        }) + "\n",
      );
      if ((await replies.next()).value !== "ready")
        refuse("The replacement pane could not prepare to resume");
      const current = (await source()).req.sighting;
      if (
        current.workspace.projectDir !== cwd ||
        current.workspace.currentDir !== req.sighting.workspace.currentDir ||
        current.transcript?.path !== transcript ||
        JSON.stringify(current.workspace.addedDirs) !==
          JSON.stringify(req.sighting.workspace.addedDirs)
      )
        refuse("The Claude workspace changed. Reopen the renderer picker.");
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
      // The helper must own recovery before the first key can reach Claude.
      // Once armed, losing the controller cannot strand an exiting session.
      timeout();
      timeout = clock.after("wait for Claude resume", 30000, () =>
        client.abort(),
      );
      socket.write("arm\n");
      if ((await replies.next()).value !== "armed")
        refuse("The replacement pane did not arm the handoff");
      if (!task.active()) {
        socket.write("cancel\n");
        refuse("The click expired before relaunch");
      }
      // Startup diagnostics belong to the user's terminal once Claude may exit.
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
      const typed = await task.input.type(hint, slashLine("/exit"), driver);
      if (typed.kind === "refused") await abandon(typed.reason);
      if ((await replies.next()).value !== "starting")
        refuse(
          "The prepared pane could not start the replacement Claude session",
        );
      // The socket is close-on-exec. A failed exec reports a final line.
      // [LAW:one-source-of-truth] The agent's own resume command for the
      // saved session, so it carries the session's directory, data directory
      // and added ones.
      if (!(await replies.next()).done) {
        const agent = launchableOf(agentOf(req.sighting.agent));
        const resume =
          agent === null
            ? null
            : resumeCommandOf(
                agent,
                req.sighting.workspace,
                req.sighting.dataDir,
                sid,
              );
        refuse(
          resume === null
            ? "Claude could not start."
            : `Claude could not start. Resume the saved session with ${shellCommandLine(resume)}.`,
        );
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
      while (!reportsAttachedClaude(task.latest(), sid, pid, nextPane)) {
        if (client.signal.aborted)
          refuse(
            `Pane ${replacement} has not reported an attached Claude for session ${sid}. Check that pane before retrying.`,
          );
        await sleep(
          clock,
          "wait for the attached Claude statusline report",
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
        "Claude relaunch timed out. Check the session's pane before trying again.",
      );
    throw error;
  } finally {
    timeout();
    rmSync(directory, { force: true, recursive: true });
  }
}
