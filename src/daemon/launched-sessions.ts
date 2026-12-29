// The sessions of the agents candybar started: which launch holds each
// session and each process, and what a launch's end does to them. A launch
// is known from its agent's spawn, before the agent says anything, and ends
// the moment its agent does, where a session nobody launched ends only by
// its silence (src/daemon/collector.ts).
//
// [LAW:one-source-of-truth] A launch holds one session: the one its agent is
// in. Any agent, launched or not, can resume a session another agent has
// left, and the host cannot see who is in a session no launch holds, so a
// launch that kept the sessions its agent left would claim and end sessions
// other agents are in. A session its agent leaves belongs to no launch and
// ends by its silence, as one nobody launched does.

import type { AgentDefinition } from "../agents/types.js";
import {
  liveness,
  type ProcessProbe,
  type StartTimeRead,
} from "../proc/process-fingerprint.js";
import { firstAncestor } from "../proc/ancestry.js";
import type { Timekeeper } from "../time.js";
import { eventLine } from "../utils/logfmt.js";
import type { DaemonLogger } from "../utils/logger.js";
import { SESSION_SWEEP_MS } from "./collector.js";
import type { KeyedEnvironment } from "./foundations/session-env.js";
import type { SessionId } from "./foundations/session-id.js";
import type { SessionSighting } from "./foundations/session-sighting.js";
import type { SourceClaim } from "./tmux-source-authority.js";

// What a launcher says of the agent it started: the agent, its process, the
// id it gave the launch, which the agent's environment names
// (src/agents/launch-hint.ts), and the session its agent is born as, which
// only a birth says. A hold says the launch stands and nothing of where its
// agent is: every reconnecting hold repeats what was true when its launcher
// started, and the agent may have moved since.
export interface LaunchFacts {
  readonly agent: AgentDefinition["id"];
  readonly pid: number;
  readonly launchId: string;
  readonly born: SessionId | null;
  // The environment the agent runs in, from a birth or a hold that says it;
  // null from a hold that says none.
  readonly environment: KeyedEnvironment | null;
}

// [LAW:types-are-the-program] Whether a report is taken. Only a report from
// an ended launch's own agent is refused: a dying agent's last tick cannot
// bring back the session its end retired.
export type Admission =
  | { readonly kind: "admitted" }
  | { readonly kind: "refused"; readonly reason: string };
const ADMITTED: Admission = { kind: "admitted" };

// A session a launch's agent was said to be in, stamped with the order the
// host heard it in.
interface Sighted {
  readonly session: SessionId;
  readonly heard: number;
}

// Where a launch's agent is: the session its latest report said, and since
// when it has been there, which decides which of two launches whose agents
// are in one session came to it first.
interface Whereabouts extends Sighted {
  readonly since: number;
}

// A launch the host holds, by the id its launcher gave it: the process it
// started, that process's start time as read when the launch was held, where
// its agent is (unknown until its birth or its agent's report says), the
// sessions a restart took from it, what it found of each process whose
// reports named it, and where it stands.
// [LAW:one-source-of-truth] Which session a launch holds is never stored: it
// is read off where its agent is, what a restart took, and which launch came
// to the session first, so no order of writes can leave a launch holding a
// session its agent has left.
interface Launch {
  readonly agent: AgentDefinition["id"];
  readonly pid: number;
  readonly id: string;
  // [LAW:no-ambient-temporal-coupling] Read once, from the first hold on:
  // the launch stands before the read settles, so no report waits on it, and
  // its end judges the agent by the read whenever it settles.
  readonly start: Promise<StartTimeRead>;
  at: Whereabouts | null;
  // A session a restart released stays out of the launch, though its old
  // agent's last reports still name the launch.
  released: ReadonlySet<SessionId>;
  // Whether each process that named this launch is its agent (Verdict). Read
  // once per process.
  readonly agents: Map<number, Verdict>;
  // How many of its launcher's connections have held it: a launcher that
  // reconnects holds the same launch on its new connection, and the close of
  // an earlier one then judges nothing.
  lifeline: number;
  phase: Phase;
  // The environment its agent runs in, as the latest frame that said one
  // said it.
  environment: KeyedEnvironment | null;
}

// [LAW:types-are-the-program] Where a launch stands, as one value: held on
// its launcher's connection; let go, its agent running on without its
// launcher, so its session ends by its silence; or ended with its agent,
// whose late reports it refuses until one sweep has passed, by when no
// process of an exited agent is left to report.
type Phase =
  | { readonly kind: "standing" }
  | { readonly kind: "let-go" }
  | { readonly kind: "ended"; readonly until: number };

// [LAW:types-are-the-program] Whether a process that named a launch is its
// agent: the launched process or one running under it. Every process the
// agent starts inherits the launch's id, a tmux server and every pane it
// later opens included, so the id alone says only that a process came from
// the agent at some point, never that it is the agent. While its parents are
// read, the latest session it reported waits. One whose parents could not be
// read is read again at its next report, and so is one that ended before
// they were: a later report from its pid is another process's.
type Verdict =
  | { readonly kind: "agent" }
  | { readonly kind: "elsewhere" | "gone" | "unread" }
  | Reading;
interface Reading {
  readonly kind: "reading";
  latest: Sighted;
}
const AGENT: Verdict = { kind: "agent" };

// Whether an ended launch refuses a process's late report, by what it found
// of the process. Only a process it found running elsewhere is any other
// session's: a dying agent's last report can come from a process whose read
// the end cut short, and an agent's parents no longer lead to a launched
// process that has exited. A process it never saw, and a report that names
// no process, is admitted, as a session that only inherited the launch's id
// would be.
const REFUSED_ONCE_ENDED: Readonly<Record<Verdict["kind"], boolean>> = {
  agent: true,
  reading: true,
  gone: true,
  unread: true,
  elsewhere: false,
};

export interface LaunchedSessionsDeps {
  readonly probe: Pick<ProcessProbe, "alive" | "startTime" | "parentOf">;
  readonly clock: Pick<Timekeeper, "monotonic" | "detach">;
  // The sessions a launch held when its agent ended, which end now.
  readonly ended: (
    sessions: ReadonlySet<SessionId>,
    processes: ReadonlySet<number>,
  ) => void;
  readonly log: DaemonLogger;
}

// What calls a release off: the session goes back to its launch if its agent
// is still in it.
export type UndoRelease = () => void;
const NOTHING_RELEASED: UndoRelease = () => {};

const without = <T>(xs: ReadonlySet<T>, x: T): ReadonlySet<T> =>
  new Set([...xs].filter((y) => y !== x));

// [LAW:no-shared-mutable-globals] The one owner of which launch holds which
// session. A session belongs to at most one launch, and a launch holds at
// most one session.
// [LAW:one-source-of-truth] A launch is one record by its id, however many
// connections its launcher holds it on, until it is let go or its sweep after
// its end has passed. Which launch holds a session is read off the standing
// ones, never kept beside.
export class LaunchedSessions {
  private readonly launches = new Map<string, Launch>();
  // [LAW:no-ambient-temporal-coupling] The order the host heard each report
  // in. A process's read settles whenever it settles, so a report it held back
  // is placed by when it was heard, never by when the read let it through.
  private order = 0;

  constructor(private readonly deps: LaunchedSessionsDeps) {}

  // Holds a launch for as long as its lifeline stands, and returns what its
  // lifeline's close does: the launch ends if its agent is gone, and is let go
  // if the agent runs on without its launcher, its session then ending by
  // silence like any other. A hold of a launch that has already ended (its
  // launcher's last word, sent after the host judged its agent gone) changes
  // nothing. A new launch's agent is in the session it was born as; a launch
  // a hold opens knows nothing of its agent until its agent's next report.
  // [LAW:no-ambient-temporal-coupling] The launch stands before the first
  // await, so a report that arrives meanwhile joins it.
  async hold(facts: LaunchFacts): Promise<() => void> {
    const known = this.current(facts.launchId);
    if (known?.phase.kind === "ended") {
      this.deps.log(
        "info",
        eventLine("launch held after its end", [
          ["agent", facts.agent],
          ["pid", String(facts.pid)],
          ["launch", facts.launchId],
        ]),
      );
      return () => {};
    }
    const launch =
      known ??
      this.add({
        agent: facts.agent,
        pid: facts.pid,
        id: facts.launchId,
        start: this.deps.probe.startTime(facts.pid),
        at: null,
        released: new Set(),
        agents: new Map([[facts.pid, AGENT]]),
        lifeline: 0,
        phase: { kind: "standing" },
        environment: null,
      });
    launch.lifeline += 1;
    launch.environment = facts.environment ?? launch.environment;
    const lifeline = launch.lifeline;
    if (known === undefined && facts.born !== null)
      this.placed(launch, this.sighted(facts.born));
    const read = await launch.start;
    // [LAW:no-silent-failure] A start time that could not be read leaves the
    // launch's end to judge its agent by its pid alone, and says so here.
    this.deps.log(
      "info",
      eventLine("launch held", [
        ["agent", facts.agent],
        ["pid", String(facts.pid)],
        ["launch", facts.launchId],
        ["sid", this.heldBy(launch) ?? "none"],
        ...(read.kind === "start"
          ? []
          : [["start", `unread: ${read.detail}`] as const]),
      ]),
    );
    return () =>
      this.deps.clock.detach(`launch end ${facts.launchId}`, () =>
        this.closed(launch, lifeline),
      );
  }

  // [LAW:single-enforcer] The one judge of a report against the launches:
  // one the standing launch it belongs to (launchOf) finds is its agent's
  // says where that agent is, and one from an ended launch's agent is
  // refused. A report from a process that only inherited the launch's id is
  // any other session's.
  // [LAW:no-ambient-temporal-coupling] A report never waits on the launch's
  // reading of its process: it is answered now, and places the agent once
  // the process is known to be the agent's.
  admit(
    sighting: Pick<SessionSighting, "sessionId" | "pid">,
    launchId: string | undefined,
  ): Admission {
    const { sessionId, pid } = sighting;
    const launch = this.launchOf(launchId, pid);
    const found = pid === undefined ? undefined : launch?.agents.get(pid);
    if (
      launch?.phase.kind === "ended" &&
      found !== undefined &&
      REFUSED_ONCE_ENDED[found.kind]
    )
      return {
        kind: "refused",
        reason: `session ${JSON.stringify(sessionId)} came from launch ${launch.id}, whose agent has exited`,
      };
    if (launch?.phase.kind === "standing" && pid !== undefined)
      this.reported(launch, pid, this.sighted(sessionId));
    return ADMITTED;
  }

  // [LAW:one-source-of-truth] The claim a report makes on its pane, judged
  // by the agent that sent it, since a pane shows the agent standing in it
  // whoever holds the session. A report from a process of a launch's agent
  // claims the session that agent is in, through the launched process, the
  // one known to stand in the pane, whichever session it named: the host
  // replays requests from sessions the agent has left. Any other report
  // claims through the process its sighting names.
  claimOf(
    sighting: Pick<SessionSighting, "sessionId" | "pid">,
    launchId: string | undefined,
  ): SourceClaim | null {
    const own = this.agentsLaunch(launchId, sighting.pid);
    const at = own?.at ?? null;
    return own !== undefined && at !== null
      ? { sid: at.session, pid: own.pid }
      : sighting.pid === undefined
        ? null
        : { sid: sighting.sessionId, pid: sighting.pid };
  }

  // [LAW:one-source-of-truth] The environment the agent a standing launch
  // started runs in: a report a feeder relays for that agent carries the
  // feeder's own, so the launch is the one source of the agent's. Null for a
  // process no standing launch started, or one whose frames said none.
  environmentOf(pid: number): KeyedEnvironment | null {
    this.forget();
    const launch = this.launchedAs(pid);
    return launch?.phase.kind === "standing" ? launch.environment : null;
  }

  // Whether a launch holds this session, which stays while its agent runs,
  // however long it is silent.
  holds(session: SessionId): boolean {
    return this.holding(session) !== undefined;
  }

  // Takes a session from the launch of the agent a restart is about to end,
  // and returns what calls that off. A restart does this before it ends the
  // agent, so the old launch's end, which comes as that agent exits, cannot
  // end the session the restart starts again and holds next, and the old
  // agent's last reports cannot bring it back into the old launch. A restart
  // called off before its new agent started gives the session back to that
  // launch if its agent is still in it, which ends it at once if its agent
  // has ended meanwhile.
  release(
    session: SessionId,
    agent: { readonly pid: number; readonly launchId: string | undefined },
  ): UndoRelease {
    const launch = this.agentsLaunch(agent.launchId, agent.pid);
    // [LAW:nothing-unseen] A restart of an agent no launch knows to be in the
    // session leaves the session where it is, and says so.
    if (launch?.at?.session !== session) {
      this.deps.log(
        "info",
        eventLine("restart released nothing", [
          ["sid", session],
          ["pid", String(agent.pid)],
          ["launch", agent.launchId ?? "none"],
        ]),
      );
      return NOTHING_RELEASED;
    }
    launch.released = new Set([...launch.released, session]);
    return () => {
      launch.released = without(launch.released, session);
      return launch.at?.session === session
        ? this.arrived(launch, session)
        : this.leftOut(launch, session, "its agent has gone elsewhere");
    };
  }

  // How many launches stand.
  get size(): number {
    return [...this.launches.values()].filter(
      (launch) => launch.phase.kind === "standing",
    ).length;
  }

  private add(launch: Launch): Launch {
    this.launches.set(launch.id, launch);
    return launch;
  }

  private sighted(session: SessionId): Sighted {
    return { session, heard: ++this.order };
  }

  // The launch by its id, once every ended launch whose sweep has passed is
  // forgotten.
  private current(id: string): Launch | undefined {
    this.forget();
    return this.launches.get(id);
  }

  private forget(): void {
    const now = this.deps.clock.monotonic();
    for (const [key, launch] of this.launches)
      if (launch.phase.kind === "ended" && launch.phase.until <= now)
        this.launches.delete(key);
  }

  // [LAW:one-source-of-truth] The launch a report belongs to: the one whose
  // own process sent it, or else the one its environment names, whose sender
  // is its agent only if it runs under the launched process. A feeder relays
  // its agent's reports from a process of its own, so they name the agent's
  // process and never the launch; a launched process is that launch's agent
  // whatever its environment says.
  private launchOf(
    launchId: string | undefined,
    pid: number | undefined,
  ): Launch | undefined {
    this.forget();
    return (
      (pid === undefined ? undefined : this.launchedAs(pid)) ??
      (launchId === undefined ? undefined : this.launches.get(launchId))
    );
  }

  // The launch whose launched process this is now. Launches are held in the
  // order they were heard, so of two standing launches of one pid the newer
  // is the one whose agent runs under it: the older's agent exited before
  // the pid could be started again. An ended launch's agent has exited too,
  // so a process running under its pid now is another's, and is not found
  // here by its pid.
  private launchedAs(pid: number): Launch | undefined {
    const launched = [...this.launches.values()].filter(
      (launch) => launch.pid === pid,
    );
    const standing = launched.findLast(
      (launch) => launch.phase.kind === "standing",
    );
    const ended = launched.findLast((launch) => launch.phase.kind === "ended");
    return (
      standing ??
      (ended !== undefined && !this.deps.probe.alive(pid) ? ended : undefined)
    );
  }

  // The launch that holds a session: of the standing launches whose agents
  // are in it and from which no restart took it, the one that came to it
  // first. Two live agents in one session leave it with that launch until
  // its agent goes elsewhere.
  private holding(session: SessionId): Launch | undefined {
    let first: { launch: Launch; since: number } | undefined;
    for (const launch of this.launches.values()) {
      const at = launch.at;
      if (
        launch.phase.kind === "standing" &&
        at?.session === session &&
        !launch.released.has(session) &&
        (first === undefined || at.since < first.since)
      )
        first = { launch, since: at.since };
    }
    return first?.launch;
  }

  // The session a launch holds, if it holds the one its agent is in.
  private heldBy(launch: Launch): SessionId | null {
    const at = launch.at;
    return at !== null && this.holding(at.session) === launch
      ? at.session
      : null;
  }

  // The standing launch a report belongs to, when the process that sent it
  // is known to be that launch's agent.
  private agentsLaunch(
    launchId: string | undefined,
    pid: number | undefined,
  ): Launch | undefined {
    const launch = this.launchOf(launchId, pid);
    return launch?.phase.kind === "standing" &&
      pid !== undefined &&
      launch.agents.get(pid)?.kind === "agent"
      ? launch
      : undefined;
  }

  // A session one of the launch's processes reported: it places the agent at
  // once from the launch's agent, after its process is read from one the
  // launch has not seen, and never from one that only inherited the launch's
  // id.
  private reported(launch: Launch, pid: number, sighted: Sighted): void {
    const verdict = launch.agents.get(pid);
    switch (verdict?.kind) {
      case "agent":
        return this.placed(launch, sighted);
      case "elsewhere":
        return;
      case "reading":
        verdict.latest = sighted;
        return;
      case "gone":
      case "unread":
      case undefined: {
        const reading: Reading = { kind: "reading", latest: sighted };
        launch.agents.set(pid, reading);
        this.deps.clock.detach(`launch ${launch.id} reads ${pid}`, () =>
          this.read(launch, pid, reading),
        );
      }
    }
  }

  // [LAW:nothing-unseen] A process that named the launch and is not its
  // agent, or whose parents could not be read, is said.
  private async read(
    launch: Launch,
    pid: number,
    reading: Reading,
  ): Promise<void> {
    const descent = await runsUnder(pid, launch.pid, this.deps.probe);
    if (descent.kind === "under") {
      launch.agents.set(pid, AGENT);
      return this.placed(launch, reading.latest);
    }
    launch.agents.set(pid, { kind: descent.kind });
    this.deps.log(
      "info",
      eventLine(UNSEEN_DESCENT[descent.kind], [
        ["launch", launch.id],
        ["pid", String(pid)],
        ["why", descent.why],
      ]),
    );
  }

  // [LAW:single-enforcer] The one way a launch learns where its agent is,
  // whether its birth names the session or its agent reports it: the agent is
  // in it now, and has left the one it was in.
  // [LAW:no-ambient-temporal-coupling] A report heard before the one the
  // launch already placed its agent by says nothing new of where it is.
  private placed(launch: Launch, { session, heard }: Sighted): void {
    const at = launch.at;
    if (at !== null && heard <= at.heard)
      return this.leftOut(launch, session, "its agent reported since");
    const since = at !== null && at.session === session ? at.since : heard;
    const held = this.heldBy(launch);
    launch.at = { session, heard, since };
    if (since !== heard) return;
    this.arrived(launch, session);
    if (held !== null) this.passedOn(held, launch);
  }

  // [LAW:nothing-unseen] A session a launch's agent left or ended in passes
  // to the standing launch whose agent came to it next, if one did, and the
  // log says so.
  private passedOn(session: SessionId, from: Launch): Launch | undefined {
    const heir = this.holding(session);
    if (heir !== undefined)
      this.deps.log(
        "info",
        eventLine("launch took session", [
          ["sid", session],
          ["launch", heir.id],
          ["from", from.id],
        ]),
      );
    return heir;
  }

  // What a session the launch's agent came to does to it. A session a
  // restart took from it, or another launch's agent came to first, stays
  // out; otherwise a standing launch holds it, an ended one ends it now as it
  // ended its own, and one let go leaves it to its silence as it left its own.
  // [LAW:nothing-unseen] Either is said, with why.
  private arrived(launch: Launch, session: SessionId): void {
    const holder = this.holding(session);
    const out = launch.released.has(session)
      ? "a restart released it"
      : holder !== undefined && holder !== launch
        ? `launch ${holder.id}'s agent is in it`
        : null;
    if (out !== null) return this.leftOut(launch, session, out);
    switch (launch.phase.kind) {
      case "standing":
        this.deps.log(
          "info",
          eventLine("launch took session", [
            ["sid", session],
            ["launch", launch.id],
          ]),
        );
        return;
      case "ended":
        this.leftOut(launch, session, "its agent has ended");
        this.ended(launch, new Set([session]));
        return;
      case "let-go":
        return this.leftOut(
          launch,
          session,
          "the launch was let go, so its session ends by its silence",
        );
    }
  }

  // These are exactly the reporters whose late ticks admission refuses.
  // A manual process showing the same session can still be using its bar.
  private ended(launch: Launch, sessions: ReadonlySet<SessionId>): void {
    const processes = new Set([launch.pid]);
    for (const [pid, verdict] of launch.agents)
      if (REFUSED_ONCE_ENDED[verdict.kind]) processes.add(pid);
    this.deps.ended(sessions, processes);
  }

  private leftOut(launch: Launch, session: SessionId, why: string): void {
    this.deps.log(
      "info",
      eventLine("launch left session out", [
        ["sid", session],
        ["launch", launch.id],
        ["why", why],
      ]),
    );
  }

  // [LAW:no-silent-failure] A launch's lifeline closed: its agent is gone and
  // its session ends, or it runs on and the launch is let go. Either is said.
  // The close of a connection the launcher has since replaced judges nothing.
  private async closed(launch: Launch, lifeline: number): Promise<void> {
    const verdict = await liveness(
      launch.pid,
      startOf(await launch.start),
      this.deps.probe,
    );
    if (launch.lifeline !== lifeline || launch.phase.kind !== "standing")
      return;
    const held = this.heldBy(launch);
    this.deps.log(
      "info",
      eventLine(verdict.live ? "launch let go" : "launch ended", [
        ["agent", launch.agent],
        ["pid", String(launch.pid)],
        ["launch", launch.id],
        ["sid", held ?? "none"],
        ["why", `its agent ${verdict.why}`],
      ]),
    );
    if (verdict.live) {
      launch.phase = { kind: "let-go" };
      this.launches.delete(launch.id);
    } else
      launch.phase = {
        kind: "ended",
        until: this.deps.clock.monotonic() + SESSION_SWEEP_MS,
      };
    // A session another standing launch's agent is in too passes to that
    // launch. Otherwise an ended launch's session ends with it, and a let-go
    // launch's by its silence.
    const heir = held === null ? undefined : this.passedOn(held, launch);
    if (!verdict.live)
      this.ended(
        launch,
        new Set(held !== null && heir === undefined ? [held] : []),
      );
  }
}

// [LAW:types-are-the-program] Whether a process runs under another: it is
// that process, or its parents lead to it; or they lead elsewhere; or one of
// them ended; or a parent could not be read, which says nothing about where
// they lead.
type Descent =
  | { readonly kind: "under" }
  | { readonly kind: "elsewhere" | "gone" | "unread"; readonly why: string };

// What the log says of a process that named a launch and was not found
// under it.
const UNSEEN_DESCENT: Readonly<
  Record<Exclude<Descent["kind"], "under">, string>
> = {
  elsewhere: "launch named by another process",
  gone: "launch named by a process that ended",
  unread: "launch cannot tell its agent",
};

// A process runs under a launch when the walk up its parents meets the
// launch's process.
async function runsUnder(
  pid: number,
  ancestor: number,
  probe: Pick<ProcessProbe, "parentOf">,
): Promise<Descent> {
  const walk = await firstAncestor(
    pid,
    (at) => at === ancestor,
    probe.parentOf,
  );
  return walk.kind === "found" ? { kind: "under" } : walk;
}

const startOf = (read: StartTimeRead): string | null =>
  read.kind === "start" ? read.token : null;
