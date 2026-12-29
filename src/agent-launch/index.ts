// `cc-candybar launch <agent> [directory]`: a coding agent started under the
// bar, on the person's terminal, as if they had started it themselves. The
// daemon knows its session from the spawn, through a connection this process
// holds for the agent's whole life, and ends the session the moment the agent
// exits (src/daemon/launched-sessions.ts). This process says nothing while
// the agent has the terminal, and exits with the agent's status, or with
// BAR_LOST when the agent ended well but the bar never held it or never heard
// it end.

import { randomUUID } from "node:crypto";
import { constants } from "node:os";
import { resolve } from "node:path";

import {
  freshLaunchOf,
  type BornSession,
  type LaunchPlace,
} from "../agents/launch.js";
import { notStartable, startableAgentOf } from "../agents/registry.js";
import type { AgentDefinition, ShippedFeeder } from "../agents/types.js";
import { startFeeder, type StartOutcome } from "../feeder/start.js";
import { startWorldOf } from "../feeder/run.js";
import { environmentHints } from "../client-hints.js";
import {
  openStream,
  type FrameStream,
  type StreamEnd,
} from "../daemon/client-frames.js";
import {
  afterStreamEnd,
  RECONNECT_MAX_MS,
  reopening,
} from "../daemon/frame-follow.js";
import {
  LAUNCH_HELD,
  parseResponse,
  ProtocolError,
  PROTOCOL_VERSION,
  type LaunchRequest,
} from "../daemon/foundations/protocol.js";
import {
  environmentKey,
  plainEnvironment,
} from "../daemon/foundations/session-env.js";
import { socketPath } from "../daemon/paths.js";
import type { Host, World } from "../host.js";
import {
  overlaid,
  type ForegroundEnd,
  type Launcher,
  type SpawnFailure,
} from "../proc/launcher.js";
import type { Timekeeper } from "../time.js";

// [LAW:effects-at-boundaries] What a launch reaches of its machine.
export interface LaunchWorld {
  readonly host: Pick<Host, "env" | "home">;
  readonly cwd: string;
  readonly launcher: Pick<Launcher, "launchForeground">;
  readonly clock: Pick<Timekeeper, "after">;
  // A connection to the daemon that opens with the frame `opens` makes as it
  // connects. `held` is the daemon acknowledging that frame; `ended` is how
  // the connection ended.
  readonly connect: (
    opens: () => LaunchRequest,
    on: LifelineEvents,
  ) => FrameStream;
  // Where a signal sent to this process is handled, until the returned
  // function hands it back.
  readonly onSignal: (
    signal: NodeJS.Signals,
    handler: () => void,
  ) => () => void;
  readonly say: (line: string) => void;
  // A fresh id: the session id candybar chooses for an agent it names at
  // birth, and the launch's own.
  readonly mint: () => string;
  // A start of the feeder candybar ships for the agent, for the process this
  // launch spawned (src/feeder/start.ts).
  readonly startFeeder: (
    feeder: ShippedFeeder,
    pid: number,
    dataDir: string,
  ) => Promise<StartOutcome>;
}

export interface LifelineEvents {
  held(): void;
  ended(end: StreamEnd): void;
}

export const LAUNCH_USAGE = "usage: cc-candybar launch <agent> [directory]";

// [LAW:types-are-the-program] A failed start's status, as a shell gives one:
// 127 for a program it cannot find, 126 for one it found and cannot run. A
// directory that is not there is no fault of the program's.
const START_FAILED: Readonly<Record<SpawnFailure["kind"], number>> = {
  "not-found": 127,
  "not-runnable": 126,
  "no-directory": 1,
  "directory-denied": 1,
  failed: 1,
};

// [LAW:types-are-the-program] The status a shell gives a job that ended so.
const statusOf = (end: ForegroundEnd): number =>
  end.kind === "exit" ? end.code : 128 + constants.signals[end.signal];

// How long the agent's end is tried on a daemon that holds no connection of
// this launch when the agent exits: a restarting daemon binds again within
// one longest reconnect wait, so two let a restart finish without holding the
// person's shell long when no daemon comes.
export const TELL_END_MS = RECONNECT_MAX_MS * 2;

export async function runLaunch(
  args: readonly string[],
  world: LaunchWorld,
): Promise<number> {
  const say = (line: string) => world.say(`cc-candybar launch: ${line}`);
  const [id, dir, ...extra] = args;
  if (id === undefined || extra.length > 0) {
    world.say(LAUNCH_USAGE);
    return 2;
  }
  const startable = startableAgentOf(id);
  if (startable === undefined) {
    say(notStartable(id));
    return 2;
  }
  const { definition: agent, launchable } = startable;
  const projectDir = resolve(world.cwd, dir ?? ".");
  const env = plainEnvironment(world.host.env);
  const hints = environmentHints(world.host, projectDir);
  const place = { projectDir, addedDirs: [] };
  const minted = world.mint();
  const launchId = world.mint();
  const dataDir = agent.dataDirOf(env, hints, projectDir);
  const fresh = freshLaunchOf(launchable, place, dataDir, minted, launchId);
  const { command } = fresh;
  // [LAW:one-source-of-truth] The agent's environment: the person's own, as
  // if they had started it, with its command's variables over it (its data
  // directory, its launch's id). The agent runs in it and a birth reports
  // it, so a birth names the launch the agent's reports will.
  const agentEnv = overlaid(env, command.env);
  // [LAW:no-ambient-temporal-coupling] Handled from before the spawn, so no
  // signal lands between the agent's start and this process standing by it;
  // the agent starts with every disposition at its default, as a spawn resets
  // them. The terminal's own signals reach the agent directly, which shares
  // this process's group; this process outlives them to tell the daemon of
  // the agent's end. A termination sent to this process alone is the agent's
  // to end on, and one that lands before the agent has started ends it as it
  // starts. Once the agent is reaped every signal is this process's own
  // again, so none reaches a pid the agent no longer holds.
  let terminated = false;
  let terminate: ((signal: NodeJS.Signals) => void) | null = null;
  const handed = [
    ...(["SIGINT", "SIGQUIT", "SIGHUP"] as const).map((signal) =>
      world.onSignal(signal, () => {}),
    ),
    world.onSignal("SIGTERM", () => {
      if (terminate === null) terminated = true;
      else terminate("SIGTERM");
    }),
  ];
  const handBack = (): void => {
    for (const back of handed) back();
  };
  const started = await world.launcher.launchForeground({
    cwd: command.dir,
    environment: agentEnv,
    bin: command.program,
    args: command.args,
    category: "agent.launch",
  });
  if (started.kind !== "started") {
    handBack();
    say(`could not start ${agent.displayName}: ${started.error}`);
    return started.kind === "failed" ? START_FAILED[started.failure.kind] : 1;
  }
  terminate = started.signal;
  if (terminated) started.signal("SIGTERM");
  const lifeline = holdLifeline(world, {
    v: PROTOCOL_VERSION,
    kind: "launch",
    agent: agent.id,
    pid: started.pid,
    launchId,
    ...framesOf(fresh.session, started.pid, place, agentEnv),
  });
  // [LAW:no-ambient-temporal-coupling] The agent's own feeder, started once
  // the daemon holds the launch, so the feeder's first delivery finds the
  // agent's environment there and the session never draws under the
  // feeder's own. It starts too once the daemon refused the launch or was
  // not there to take it: no daemon starts for a launch, and the feeder's
  // first delivery is what starts one, which never reaches the daemon it
  // starts. The launch then holds on the next reconnect, and the feeder's
  // next delivery, on the session's next change, draws under the agent's
  // environment. An agent that exits first has nothing to feed. It starts
  // before the agent's hook first fires, at the first prompt; what a
  // refusal says waits until the agent exits.
  const fed = lifeline.decided.then((decided) =>
    decided === "closed"
      ? []
      : feederStarted(world, agent.client, started.pid, dataDir),
  );
  const ended = await started.ended;
  handBack();
  // [LAW:no-silent-failure] Said only now, never over the agent's screen.
  const untold = [...(await lifeline.close()), ...(await fed)];
  for (const line of untold) say(line);
  // A launch is for an agent under the bar, so one the bar never saw or never
  // heard end failed, however well the agent ended: its status says so, and a
  // window that keeps a failed launch keeps these lines on screen. An agent
  // can exit with any status itself, BAR_LOST's too, so these lines are what
  // say the bar lost it.
  const status = statusOf(ended);
  return status === 0 && untold.length > 0 ? BAR_LOST : status;
}

// What the person should hear of the feeder an agent's definition says
// candybar ships for it, once the agent has exited: nothing once one holds
// or was started for it, and nothing for an agent that has none.
async function feederStarted(
  world: Pick<LaunchWorld, "startFeeder">,
  client: AgentDefinition["client"],
  pid: number,
  dataDir: string | undefined,
): Promise<readonly string[]> {
  if (client.kind !== "feeder" || client.shipped === null) return [];
  if (dataDir === undefined)
    return [
      "the agent's feeder was not started: its environment names no data directory",
    ];
  const outcome = await world.startFeeder(client.shipped, pid, dataDir);
  return outcome.kind === "refused"
    ? [`the agent's feeder was not started: ${outcome.reason}`]
    : [];
}

type Launched = LaunchRequest["launched"];

interface LaunchFrames extends Omit<LaunchRequest, "launched"> {
  // What the launch's first frame says of it.
  readonly opening: Launched;
  // What every later frame says of it.
  readonly holding: Launched;
}

// [LAW:dataflow-not-control-flow] The session the agent is born as decides
// the launch's first frame: a birth that sights it, or, for an agent that
// names its own, a hold. Every frame says the environment the agent runs in,
// since a report a feeder relays for the agent carries the feeder's own.
function framesOf(
  session: BornSession,
  pid: number,
  place: LaunchPlace,
  env: Readonly<Record<string, string>>,
): Pick<LaunchFrames, "opening" | "holding"> {
  const envKey = environmentKey(env);
  const holding: Launched = { kind: "environment", env, envKey };
  switch (session.kind) {
    case "known":
      return {
        opening: {
          kind: "birth",
          sessionId: session.of(pid),
          cwd: place.projectDir,
          addedDirs: [...place.addedDirs],
          env,
          envKey,
        },
        holding,
      };
    case "reported":
      return { opening: holding, holding };
  }
}

// [LAW:no-silent-failure] sysexits' EX_UNAVAILABLE: the service the launch
// is for, the bar, was not there for it.
export const BAR_LOST = 69;

const NEVER_REACHED =
  "the daemon did not accept the launch, so the bar tracked this session only through its own reports";
const END_UNTOLD =
  "the daemon could not be notified that the agent ended, so the bar may retain the session until the session stops reporting";

// [LAW:no-ambient-temporal-coupling] The connection the daemon judges the
// launch's end by, held for as long as the agent runs. A connection stands
// once the daemon acknowledges its frame; one that ends is opened again on
// the stream's backoff, which starts over after one that stood. Its close
// returns what the person should hear of it: it closes the standing
// connection, so the daemon judges the agent's end at that close, and when
// none stands it opens one more and closes it once it stands, so the daemon
// still hears of the end at once. `decided` settles once its first
// connection has an outcome (held, refused or ended), or it closed first.
function holdLifeline(
  world: Pick<LaunchWorld, "connect" | "clock">,
  frames: LaunchFrames,
): {
  readonly decided: Promise<"answered" | "closed">;
  close(): Promise<readonly string[]>;
} {
  const { opening, holding, ...launch } = frames;
  const holdFrame: LaunchRequest = { ...launch, launched: holding };
  const openingFrame: LaunchRequest = { ...launch, launched: opening };
  // Whether a daemon has held the launch, on its opening frame or on the one
  // hold that tells it the agent ended. Until one has, every connection
  // carries the opening frame, since a daemon can go down after the connect
  // and before it reads the frame; after, every connection holds the launch
  // without sighting it again, since the agent's own reports have said more
  // by then.
  let held = false;
  let refused: string | null = null;
  let decide!: (decided: "answered" | "closed") => void;
  const decided = new Promise<"answered" | "closed">((resolve) => {
    decide = resolve;
  });
  let current: FrameStream | null = null;
  let standing = false;
  // [LAW:one-source-of-truth] The backoff every follower waits out.
  const reopen = reopening(world.clock, "launch reconnect", () => open());
  // Set once the agent has exited: what the next standing connection or a
  // refusal does with the end.
  let told: ((untold: boolean) => void) | null = null;
  const said = (untold: boolean): readonly string[] =>
    refused !== null
      ? [refused]
      : [...(held ? [] : [NEVER_REACHED]), ...(untold ? [END_UNTOLD] : [])];
  const open = (): void => {
    standing = false;
    const stream = world.connect(
      () => {
        return told !== null || held ? holdFrame : openingFrame;
      },
      {
        held: () => {
          if (stream !== current) return;
          decide("answered");
          held = true;
          standing = true;
          reopen.stood("frame-ok");
          if (told !== null) {
            stream.close();
            told(false);
          }
        },
        ended: (end) => {
          if (end.kind === "closed-here" || stream !== current) return;
          decide("answered");
          standing = false;
          const after = afterStreamEnd(end);
          if (after.kind !== "reconnect") {
            refused =
              after.kind === "off"
                ? `the daemon refused the launch: ${after.resp.error}`
                : after.reason;
            told?.(false);
            return;
          }
          reopen.fault();
        },
      },
    );
    current = stream;
  };
  open();
  return {
    decided,
    close: () =>
      new Promise((resolve) => {
        decide("closed");
        if (refused !== null || standing) {
          current?.close();
          resolve(said(false));
          return;
        }
        const giveUp = world.clock.after("launch end told", TELL_END_MS, () => {
          told = null;
          reopen.cancel();
          current?.close();
          resolve(said(true));
        });
        told = (untold) => {
          told = null;
          giveUp();
          reopen.cancel();
          resolve(said(untold));
        };
      }),
  };
}

// The launch as this process runs it: the daemon at its socket, the process's
// own signals and stderr.
export function processLaunchWorld(world: World): LaunchWorld {
  const path = socketPath(world.host);
  return {
    host: world.host,
    cwd: process.cwd(),
    launcher: world.launcher,
    clock: world.clock,
    connect: (opens, on) =>
      openStream(
        path,
        opens,
        // [LAW:parse-dont-validate] The daemon answers a launch once: its
        // acknowledgement as it holds it, or its refusal. Any other answer
        // fails the connection, as a frame that is no response does.
        (raw) => {
          const resp = parseResponse(raw);
          if (!resp.ok) return resp;
          if (!("launch" in resp) || resp.launch !== LAUNCH_HELD.launch)
            throw new ProtocolError(
              `a launch answered with ${JSON.stringify(resp)}`,
            );
          on.held();
          return null;
        },
        on.ended,
      ),
    onSignal: (signal, handler) => {
      process.on(signal, handler);
      return () => void process.off(signal, handler);
    },
    say: (line) => void process.stderr.write(`${line}\n`),
    mint: randomUUID,
    startFeeder: (feeder, pid, dataDir) =>
      startFeeder(startWorldOf(world), feeder, pid, dataDir),
  };
}
