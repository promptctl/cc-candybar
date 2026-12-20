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
import type { Timekeeper } from "../time.js";
import { eventLine } from "../utils/logfmt.js";
import type { DaemonLogger } from "../utils/logger.js";
import { SESSION_SWEEP_MS } from "./collector.js";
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
}

// A report the host already heard, naming a launch: its session and the
// process that sent it.
export interface HeardReport {
  readonly sessionId: SessionId;
  readonly pid: number;
}

// [LAW:types-are-the-program] Whether a report is taken. Only a report from
// an ended launch's own agent is refused: a dying agent's last tick cannot
// bring back the session its end retired.
export type Admission =
  | { readonly kind: "admitted" }
  | { readonly kind: "refused"; readonly reason: string };
const ADMITTED: Admission = { kind: "admitted" };

// A launch the host holds, by the id its launcher gave it: the process it
// started, that process's start time as read when the launch was held, the
// session its agent is in (none until its birth or its agent's report says,
// and none once a restart took it), what it found of each process whose
// reports named it, and where it stands. A session a restart released stays
// out of it, though its old agent's last reports still name the launch.
interface Launch {
  readonly agent: AgentDefinition["id"];
  readonly pid: number;
  readonly id: string;
  // [LAW:no-ambient-temporal-coupling] Read once, from the first hold on:
  // the launch stands before the read settles, so no report waits on it, and
  // its end judges the agent by the read whenever it settles.
  readonly start: Promise<StartTimeRead>;
  session: SessionId | null;
  released: ReadonlySet<SessionId>;
  // Whether each process that named this launch is its agent (Verdict). Read
  // once per process.
  readonly agents: Map<number, Verdict>;
  // How many of its launcher's connections have held it: a launcher that
  // reconnects holds the same launch on its new connection, and the close of
  // an earlier one then judges nothing.
  lifeline: number;
  phase: Phase;
}

// [LAW:types-are-the-program] Where a launch stands, as one value: held on
// its launcher's connection; let go, its agent running on without its
// launcher, so its sessions end by their silence; or ended with its agent,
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
// read, the sessions it reported wait to join; one whose parents could not
// be read is read again at its next report.
type Verdict =
  | { readonly kind: "agent" }
  | { readonly kind: "elsewhere" }
  | { readonly kind: "unread" }
  | { readonly kind: "reading"; readonly sessions: SessionId[] };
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
  unread: true,
  elsewhere: false,
};

export interface LaunchedSessionsDeps {
  readonly probe: Pick<ProcessProbe, "alive" | "startTime" | "parentOf">;
  readonly clock: Pick<Timekeeper, "monotonic" | "detach">;
  // The sessions a launch held when its agent ended, which end now.
  readonly ended: (sessions: ReadonlySet<SessionId>) => void;
  // [LAW:one-source-of-truth] The latest report the host heard naming the
  // launch, read from the host's one record of each session's latest
  // request, or null when it heard none.
  readonly lastReport: (launchId: string) => HeardReport | null;
  readonly log: DaemonLogger;
}

// What calls a release off: the session goes back to its launch as a
// session of the launch's arrives, unless its agent has reported another
// since.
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

  constructor(private readonly deps: LaunchedSessionsDeps) {}

  // Holds a launch for as long as its lifeline stands, and returns what its
  // lifeline's close does: the launch ends if its agent is gone, and is let go
  // if the agent runs on without its launcher, its sessions then ending by
  // silence like any other. A hold of a launch that has already ended (its
  // launcher's last word, sent after the host judged its agent gone) changes
  // nothing. A new launch's agent is in the session it was born as, or in
  // what its latest report already heard says, whichever came to the host
  // last; a launch a hold opens knows nothing of its agent until a report.
  // [LAW:no-ambient-temporal-coupling] The launch stands before the first
  // await, so a report that arrives meanwhile joins it, and one that arrived
  // before the hold is read now: report and hold come in either order after
  // the host restarts, and the order must not decide what the launch knows.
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
        session: null,
        released: new Set(),
        agents: new Map([[facts.pid, AGENT]]),
        lifeline: 0,
        phase: { kind: "standing" },
      });
    launch.lifeline += 1;
    const lifeline = launch.lifeline;
    if (known === undefined) this.learn(launch, facts.born);
    const read = await launch.start;
    // [LAW:no-silent-failure] A start time that could not be read leaves the
    // launch's end to judge its agent by its pid alone, and says so here.
    this.deps.log(
      "info",
      eventLine("launch held", [
        ["agent", facts.agent],
        ["pid", String(facts.pid)],
        ["launch", facts.launchId],
        ["sid", launch.session ?? "none"],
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
  // one the standing launch its environment names finds is its agent's joins
  // it, and one from an ended launch's agent is refused. A report from a
  // process that only inherited the launch's id is any other session's.
  // [LAW:no-ambient-temporal-coupling] A report never waits on the launch's
  // reading of its process: it is answered now, and its session joins once
  // the process is known to be the agent's.
  admit(
    sighting: Pick<SessionSighting, "sessionId" | "pid">,
    launchId: string | undefined,
  ): Admission {
    const { sessionId, pid } = sighting;
    const launch = launchId === undefined ? undefined : this.current(launchId);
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
      this.reported(launch, pid, sessionId);
    return ADMITTED;
  }

  // [LAW:one-source-of-truth] The claim a session's report makes on its pane:
  // a launch's, the process known to stand in the pane with the session its
  // agent is in, for a report from one of its agent's processes, whichever
  // session that report named (a request the host replays can be one its
  // agent has since left), or for a report of its session; a session nobody
  // launched claims through the process its sighting names.
  claimOf(
    sighting: Pick<SessionSighting, "sessionId" | "pid">,
  ): SourceClaim | null {
    const launch =
      this.standingFor(sighting.pid) ?? this.holding(sighting.sessionId);
    const session = launch?.session ?? null;
    return launch !== undefined && session !== null
      ? { sid: session, pid: launch.pid }
      : sighting.pid === undefined
        ? null
        : { sid: sighting.sessionId, pid: sighting.pid };
  }

  // Whether a launch holds this session, which stays while its agent runs,
  // however long it is silent.
  holds(session: SessionId): boolean {
    return this.holding(session) !== undefined;
  }

  // Takes a session from whichever launch holds it, leaving it to none, and
  // returns what calls that off. A restart does this before it ends the
  // session's agent, so the old launch's end, which comes as that agent
  // exits, cannot end the session the restart starts again and holds next,
  // and the old agent's last reports cannot bring it back into the old
  // launch. A restart called off before its new agent started gives the
  // session back to its launch, which ends it at once if its agent has ended
  // meanwhile. One whose agent has reported another session since keeps
  // that one.
  release(session: SessionId): UndoRelease {
    const launch = this.holding(session);
    if (launch === undefined) return NOTHING_RELEASED;
    launch.session = null;
    launch.released = new Set([...launch.released, session]);
    return () => {
      launch.released = without(launch.released, session);
      if (launch.session === null) this.join(launch, session);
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

  // The launch by its id, once every ended launch whose sweep has passed is
  // forgotten.
  private current(id: string): Launch | undefined {
    const now = this.deps.clock.monotonic();
    for (const [key, launch] of this.launches)
      if (launch.phase.kind === "ended" && launch.phase.until <= now)
        this.launches.delete(key);
    return this.launches.get(id);
  }

  private holding(session: SessionId): Launch | undefined {
    for (const launch of this.launches.values())
      if (launch.phase.kind === "standing" && launch.session === session)
        return launch;
    return undefined;
  }

  // The standing launch whose agent `pid` is known to be.
  private standingFor(pid: number | undefined): Launch | undefined {
    for (const launch of this.launches.values())
      if (
        launch.phase.kind === "standing" &&
        pid !== undefined &&
        launch.agents.get(pid)?.kind === "agent"
      )
        return launch;
    return undefined;
  }

  // What a new launch knows of where its agent is: the session it was born
  // as, then the latest report the host already heard naming it, judged as
  // any report of its agent is.
  private learn(launch: Launch, born: SessionId | null): void {
    if (born !== null) this.join(launch, born);
    const heard = this.deps.lastReport(launch.id);
    if (heard !== null) this.reported(launch, heard.pid, heard.sessionId);
  }

  // A session one of the launch's processes reported: it joins at once from
  // the launch's agent, after its process is read from one the launch has
  // not seen, and never from one that only inherited the launch's id.
  private reported(launch: Launch, pid: number, session: SessionId): void {
    const verdict = launch.agents.get(pid);
    switch (verdict?.kind) {
      case "agent":
        this.join(launch, session);
        return;
      case "elsewhere":
        return;
      case "reading":
        verdict.sessions.push(session);
        return;
      case "unread":
      case undefined: {
        const waiting = [session];
        launch.agents.set(pid, { kind: "reading", sessions: waiting });
        this.deps.clock.detach(`launch ${launch.id} reads ${pid}`, () =>
          this.read(launch, pid, waiting),
        );
      }
    }
  }

  // [LAW:nothing-unseen] A process that named the launch and is not its
  // agent, or whose parents could not be read, is said.
  // `waiting` is the sessions its process reported while it was read.
  private async read(
    launch: Launch,
    pid: number,
    waiting: readonly SessionId[],
  ): Promise<void> {
    const descent = await runsUnder(pid, launch.pid, this.deps.probe);
    if (descent.kind === "under") {
      launch.agents.set(pid, AGENT);
      for (const session of waiting) this.join(launch, session);
      return;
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

  // [LAW:single-enforcer] The one way a session comes to a launch, whether
  // its birth names it, its agent reports it, or a restart gives it back: the
  // launch's agent is in it now. A launch never takes one a restart took from
  // it, nor one another launch's agent is in: two live agents in one session
  // leave it with the launch that came to it first, until that launch's agent
  // reports another. Otherwise the launch's phase decides: a standing launch
  // holds it in place of the one its agent left, which then belongs to no
  // launch; an ended one ends it now as it ended its own; and one let go
  // leaves it to its silence as it left its own.
  // [LAW:nothing-unseen] A session a launch left out is said, with why.
  private join(launch: Launch, session: SessionId): void {
    const holder = this.holding(session);
    if (holder === launch) return;
    if (launch.released.has(session))
      return this.leftOut(launch, session, "a restart released it");
    if (holder !== undefined)
      return this.leftOut(
        launch,
        session,
        `launch ${holder.id}'s agent is in it`,
      );
    switch (launch.phase.kind) {
      case "standing":
        launch.session = session;
        return;
      case "ended":
        this.deps.ended(new Set([session]));
        return;
      case "let-go":
        return this.leftOut(
          launch,
          session,
          "the launch was let go, so its sessions end by their silence",
        );
    }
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
  // its sessions end, or it runs on and the launch is let go. Either is said.
  // The close of a connection the launcher has since replaced judges nothing.
  private async closed(launch: Launch, lifeline: number): Promise<void> {
    const verdict = await liveness(
      launch.pid,
      startOf(await launch.start),
      this.deps.probe,
    );
    if (launch.lifeline !== lifeline || launch.phase.kind !== "standing")
      return;
    this.deps.log(
      "info",
      eventLine(verdict.live ? "launch let go" : "launch ended", [
        ["agent", launch.agent],
        ["pid", String(launch.pid)],
        ["launch", launch.id],
        ["sid", launch.session ?? "none"],
        ["why", `its agent ${verdict.why}`],
      ]),
    );
    if (verdict.live) {
      launch.phase = { kind: "let-go" };
      this.launches.delete(launch.id);
      return;
    }
    launch.phase = {
      kind: "ended",
      until: this.deps.clock.monotonic() + SESSION_SWEEP_MS,
    };
    this.deps.ended(new Set(launch.session === null ? [] : [launch.session]));
  }
}

// [LAW:types-are-the-program] Whether a process runs under another: it is
// that process, or its parents lead to it; or they lead elsewhere; or a
// parent could not be read, which says nothing about where they lead.
type Descent =
  | { readonly kind: "under" }
  | { readonly kind: "elsewhere" | "unread"; readonly why: string };

// What the log says of a process that named a launch and was not found
// under it.
const UNSEEN_DESCENT: Readonly<
  Record<Exclude<Descent["kind"], "under">, string>
> = {
  elsewhere: "launch named by another process",
  unread: "launch cannot tell its agent",
};

// [LAW:dataflow-not-control-flow] exception: which parent is read next
// depends on the last read. The walk ends at the ancestor, at the machine's
// first process or a pid seen twice, or at a parent that cannot be read.
async function runsUnder(
  pid: number,
  ancestor: number,
  probe: Pick<ProcessProbe, "parentOf">,
): Promise<Descent> {
  const seen = new Set<number>();
  for (let at = pid; at !== ancestor; ) {
    if (at <= 1 || seen.has(at))
      return { kind: "elsewhere", why: `its parents never reach ${ancestor}` };
    seen.add(at);
    const read = await probe.parentOf(at);
    if (read.kind === "unavailable")
      return {
        kind: "unread",
        why: `process ${at}'s parent cannot be read: ${read.detail}`,
      };
    at = read.pid;
  }
  return { kind: "under" };
}

const startOf = (read: StartTimeRead): string | null =>
  read.kind === "start" ? read.token : null;
