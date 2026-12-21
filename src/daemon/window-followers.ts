import { compareStructural, observable, reaction, runInAction } from "mobx";
import { printedRows } from "../render/printed-statusline.js";
import { barWindowArgv } from "../bar-window/args.js";
import { SOURCE_PANE_CLOSED } from "../bar-window/exit.js";
import {
  encodeHostCommand,
  readFollowerStatus,
  type FollowerStatus,
  type GeometryCommand,
} from "../bar-window/wire.js";
import type {
  PanelGeometry,
  PanelPresence,
} from "../bar-window/panel-protocol.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import {
  OWNER_CONTEXT,
  whyFailed,
  type Launcher,
  type Channel,
} from "../proc/launcher.js";
import type { Timekeeper } from "../time.js";
import {
  paneIn,
  paneKey,
  SERVER_REPLACED,
  type SessionPane,
  type TmuxHint,
} from "../tmux-hint.js";
import {
  changeLogger,
  type DaemonLogger,
  type LogLevel,
} from "../utils/logger.js";
import { backedOffMs, type Every } from "../utils/period.js";
import type { SessionId } from "./foundations/session-id.js";
import type { BarPaneHost } from "./lane-setup.js";
import { runsProcess, type PaneVisibility } from "./pane-visibility.js";

// A pane that went with its server is a refusal like any other reason a
// session has no pane, so the session's ⚠ names the real cause.
export const WINDOW_SERVER_REPLACED = `The window surface's tmux pane is gone: ${SERVER_REPLACED}.`;

export interface WindowDemand {
  readonly target: SessionPane;
}

// [LAW:single-enforcer] A demand is read once: followed on its pane, or
// refused for a reason. Both what the host observes and what it starts
// come from this reading.
type Resolved =
  | {
      readonly kind: "follow";
      readonly pane: TmuxHint;
    }
  | { readonly kind: "refuse"; readonly reason: string };

// A session's follower starts again after one ended as the host's observer
// and a follower's reads try again: 5 s, doubling to a minute.
const RESTART: Every = { okMs: 0, failedMs: 5000 };
const RESTART_MAX_MS = 60_000;

// [LAW:types-are-the-program] A session whose follower ended waits: parked
// after its follower found Claude's pane gone, restarting until its wait is
// over, then due to start. `ended` counts its followers in a row that ended
// since one found Claude's pane. Each wait ends by its own `cancel`: a
// restarting wait's cancels its timer, and a parked or due wait holds none.
interface Wait {
  readonly pane: TmuxHint;
  readonly ended: number;
}
type Waiting =
  | (Wait & { readonly kind: "restarting"; readonly cancel: () => void })
  | (Wait & { readonly kind: "parked" | "due"; cancel(): void });

const untimed = (
  kind: "parked" | "due",
  pane: TmuxHint,
  ended: number,
): Waiting => ({ kind, pane, ended, cancel() {} });

interface Following {
  readonly channel: Channel;
  readonly pane: TmuxHint;
  // The followers in a row on this session that ended before it.
  readonly ended: number;
  found: boolean;
  // The rows of the last statusline answer Claude took in its pane, once it
  // has taken one there. [LAW:one-source-of-truth] exception: this is what
  // Claude printed, not what tmux reads. The two differ while the pane hides
  // its rows, as in copy mode, and after a timed-out answer's notice, which is
  // not recorded here. So this decides only when an early read is asked.
  takenRows: number | null;
  // Says where the host reads Claude's statusline printed in its pane, once
  // for each change of that, and the reading the follower starts from.
  readonly logPrinted: (entry: [LogLevel, string]) => void;
  readonly gone: Promise<void>;
  stop: () => void;
  stopping: boolean;
}

// [LAW:single-enforcer] Another session's follower on a pane starts once the
// retiring one has exited.
export class WindowFollowers {
  private readonly desired = observable.map<SessionId, Resolved>(
    {},
    { deep: false },
  );
  // What each session's follower last said, or the host's account of how it
  // ended, until the next one speaks.
  private readonly inputIssues = observable.map<SessionId, string>();
  private readonly said = observable.map<SessionId, string>();
  private readonly active = new Map<SessionId, Following>();
  private readonly height = observable.map<
    SessionId,
    Extract<PanelGeometry, { kind: "contentHeight" }>
  >({}, { deep: false });
  // [LAW:types-are-the-program] Only an active follower can reserve rows.
  // Its first measurement precedes the native panel's first state.
  private readonly presence = observable.map<
    SessionId,
    "measuring" | PanelPresence
  >();
  private readonly waiting = new Map<SessionId, Waiting>();
  private readonly stopLogging: () => void;
  private closing = false;

  constructor(
    private readonly launcher: Pick<Launcher, "launchChannel">,
    private readonly host: BarPaneHost,
    private readonly clock: Timekeeper,
    private readonly log: DaemonLogger,
    private readonly supported: boolean,
    // The host's one observer of each tmux server: why it cannot hear one,
    // and the panes it last read there.
    private readonly servers: Pick<
      PaneVisibility,
      "loss" | "view" | "geometry" | "readEarly"
    >,
    private readonly configure: (
      session: SessionId,
      command: GeometryCommand,
    ) => void,
  ) {
    // [LAW:nothing-unseen] A session's window issue is logged as it changes.
    this.stopLogging = reaction(
      () => new Map([...this.desired.keys()].map((s) => [s, this.issue(s)])),
      (next, prior) => {
        for (const session of new Set([...prior.keys(), ...next.keys()])) {
          const reason = next.get(session) ?? "";
          if ((prior.get(session) ?? "") !== reason)
            log(
              reason ? "warn" : "info",
              `window sid=${JSON.stringify(session)} ${reason || "ready"}`,
            );
        }
      },
      { equals: compareStructural },
    );
  }

  // [LAW:one-source-of-truth] A session's window issue is derived from its
  // demand, the host's loss of its server and what its follower last said,
  // so only its own cause's resolution clears it. "" is none.
  issue(session: SessionId): string {
    const want = this.desired.get(session);
    if (want === undefined) return "";
    if (want.kind === "refuse") return want.reason;
    const lost = this.servers.loss(want.pane.socket);
    // [LAW:single-enforcer] A bar shows what the person at it can act on; the
    // host's defect in reading the server is its log's alone.
    if (lost && lost.kind !== "defect")
      return `The host cannot observe this tmux server: ${lost.reason}`;
    return this.inputIssues.get(session) || this.said.get(session) || "";
  }

  clickIssue(session: SessionId, reason: string) {
    runInAction(() =>
      reason
        ? this.inputIssues.set(session, reason)
        : this.inputIssues.delete(session),
    );
  }

  visible(session: SessionId): boolean {
    return this.presence.get(session) === "ready";
  }

  // [LAW:one-source-of-truth] A first measurement can request room before
  // placement. An idle panel's last height still lets a follower locate it,
  // but cannot reserve blank rows in the current terminal reply.
  rows(session: SessionId): number {
    const state = this.presence.get(session);
    return state === "measuring" || state === "ready"
      ? (this.height.get(session)?.rows ?? 0)
      : 0;
  }

  reset(session: SessionId): void {
    runInAction(() => {
      this.clickIssue(session, "");
      this.height.delete(session);
      if (this.presence.has(session)) this.presence.set(session, "measuring");
    });
    const follower = this.active.get(session);
    if (follower && this.live(session, follower))
      follower.channel.write(encodeHostCommand({ kind: "reset" }));
  }

  geometry(session: SessionId, event: PanelGeometry): void {
    if (event.kind === "contentHeight")
      runInAction(() => this.height.set(session, event));
    const follower = this.active.get(session);
    if (!follower || !this.live(session, follower)) return;
    if (event.kind === "panelState")
      runInAction(() => this.presence.set(session, event.state));
    follower.channel.write(encodeHostCommand(event));
  }

  private hide(session: SessionId) {
    runInAction(() => this.presence.delete(session));
    this.configure(session, { kind: "layout", placement: "hidden" });
    this.configure(session, { kind: "clients", clients: [] });
  }

  private report(session: SessionId, reason: string) {
    runInAction(() => this.said.set(session, reason));
  }

  private live(session: SessionId, follower: Following): boolean {
    return (
      !this.closing &&
      !follower.stopping &&
      this.active.get(session) === follower
    );
  }

  // [LAW:no-ambient-temporal-coupling] Send the rows the observer will
  // invalidate. An independent read could catch a transient move between
  // identical observations and leave the panel there indefinitely.
  private measured(pane: TmuxHint) {
    const view = this.servers.geometry(pane.socket);
    return view ? paneIn(view, pane)?.footer : undefined;
  }

  printed(pane: TmuxHint) {
    return printedRows(this.measured(pane) ?? "");
  }

  // [LAW:single-enforcer] The host's one observer of a tmux server says when
  // what a follower lays out from may have moved there. A follower installs
  // nothing on the server to hear it.
  // [LAW:nothing-unseen] Each change in the rows printed in a follower's pane
  // is logged where the host learns of it, whichever read or notice found it.
  tmuxMoved(socket: string) {
    for (const [session, follower] of this.active) {
      if (!this.live(session, follower) || follower.pane.socket !== socket)
        continue;
      const footer = this.measured(follower.pane);
      this.notePrinted(session, follower, footer);
      follower.channel.write(encodeHostCommand({ kind: "tmux", footer }));
    }
  }

  // [LAW:one-source-of-truth] The log and the channel take the same read, so the
  // rows it names are the rows the follower lays out from.
  private notePrinted(
    session: SessionId,
    follower: Following,
    footer: string | undefined,
  ): void {
    const printed = printedRows(footer ?? "");
    follower.logPrinted([
      "info",
      `window sid=${JSON.stringify(session)} pane=${follower.pane.pane} printed ${
        printed
          ? `rows=${printed.rows} top=${printed.top} via=${printed.via}`
          : `none sample=${footer ?? "unread"}`
      }`,
    ]);
  }

  // Claude's statusline in `pane` took an answer `rows` rows tall. An answer of
  // another height than the last moves the rows a panel there stands on, which
  // tmux reports up to a second later, so the pane's server is read early for it.
  // [LAW:dataflow-not-control-flow] exception: the early read is an effect, and
  // it runs once for a change of height, never for each answer. The rows a read
  // finds can go on differing from the answer's for as long as the pane hides
  // them, in copy mode or scrolled away, so a read for each answer would find
  // them no sooner than the subscription does.
  statuslineTaken(pane: TmuxHint, rows: number): void {
    const key = paneKey(pane);
    for (const [session, follower] of this.active) {
      if (
        !this.live(session, follower) ||
        paneKey(follower.pane) !== key ||
        follower.takenRows === rows
      )
        continue;
      this.servers.readEarly(
        pane.socket,
        `sid=${JSON.stringify(session)} pane=${pane.pane} rows=${rows} was=${follower.takenRows ?? "-"}`,
      );
      follower.takenRows = rows;
    }
  }

  // A session parked on its follower's report that Claude's pane closed
  // follows again on its own word, a statusline request naming that pane,
  // while the host reads a pane running a process there. Only a live Claude
  // sends one, so a new server reusing the pane id lifts no dead session's
  // park, and a follower is never started to find a pane the host reads
  // nothing in.
  heardFrom(session: SessionId, pane: TmuxHint) {
    const wait = this.waiting.get(session);
    if (
      wait?.kind === "parked" &&
      paneKey(wait.pane) === paneKey(pane) &&
      this.reads(pane)
    )
      this.restart(session, wait.pane, wait.ended);
  }

  private reads(pane: TmuxHint): boolean {
    const view = this.servers.view(pane.socket);
    return view !== null && runsProcess(view, pane);
  }

  // [LAW:single-enforcer] Every start of a session's follower after one
  // ended waits here, longer for each in a row that never found Claude's
  // pane, so a follower that cannot follow costs the machine almost nothing
  // however long that lasts.
  private restart(sid: SessionId, pane: TmuxHint, ended: number) {
    this.waiting.set(sid, {
      kind: "restarting",
      pane,
      ended,
      cancel: this.clock.after(
        `window follower restart ${sid}`,
        backedOffMs(RESTART, ended, RESTART_MAX_MS),
        () => {
          this.waiting.set(sid, untimed("due", pane, ended));
          this.reconcile();
        },
        { unref: true },
      ),
    });
  }

  // The tmux servers a followed session lays out on, which the host observes.
  sockets(): ReadonlySet<string> {
    return new Set(
      [...this.desired.values()].flatMap((want) =>
        want.kind === "follow" ? [want.pane.socket] : [],
      ),
    );
  }

  private resolve(want: WindowDemand): Resolved {
    if (want.target.kind === "refused")
      return { kind: "refuse", reason: want.target.reason };
    if (!this.supported)
      return { kind: "refuse", reason: "The window surface requires macOS." };
    return {
      kind: "follow",
      pane: want.target.hint,
    };
  }

  declare(desired: ReadonlyMap<SessionId, WindowDemand>) {
    // Each session's entry moves only when its own demand does, so a
    // demand elsewhere re-derives no other session's issue.
    runInAction(() => {
      for (const session of [...this.desired.keys()])
        if (!desired.has(session)) {
          this.desired.delete(session);
          this.height.delete(session);
        }
      for (const [session, want] of desired) {
        const next = this.resolve(want);
        if (!compareStructural(this.desired.get(session), next)) {
          this.desired.set(session, next);
          // A closed pane's diagnostic belongs to that pane. A resumed
          // session can already be drawing in its replacement.
          this.said.delete(session);
        }
      }
      for (const session of [...this.said.keys()])
        if (!desired.has(session)) this.said.delete(session);
    });
    for (const [sid, wait] of this.waiting) {
      const want = this.desired.get(sid);
      if (
        want?.kind !== "follow" ||
        paneKey(want.pane) !== paneKey(wait.pane)
      ) {
        wait.cancel();
        this.waiting.delete(sid);
      }
    }
    this.reconcile();
  }

  private reconcile() {
    if (this.closing) return;
    const retiring = new Set<string>();
    for (const [sid, follower] of this.active) {
      const want = this.desired.get(sid);
      if (
        want?.kind !== "follow" ||
        paneKey(want.pane) !== paneKey(follower.pane)
      ) {
        follower.stop();
      }
      if (follower.stopping) retiring.add(paneKey(follower.pane));
    }
    for (const [sid, want] of this.desired) {
      const wait = this.waiting.get(sid);
      if (
        want.kind === "follow" &&
        !this.active.has(sid) &&
        (wait === undefined || wait.kind === "due") &&
        !retiring.has(paneKey(want.pane))
      ) {
        this.waiting.delete(sid);
        this.start(sid, want.pane, wait?.ended ?? 0);
      }
    }
  }

  private start(sid: SessionId, pane: TmuxHint, ended: number) {
    let reason = "";
    const heard = (message: string) => {
      reason = message;
      if (this.live(sid, follower)) this.report(sid, message);
    };
    const stdout = lineSplitter((line) => {
      let status: FollowerStatus;
      try {
        status = readFollowerStatus(line);
      } catch (e) {
        heard(String(e));
        return;
      }
      // [LAW:dataflow-not-control-flow] A window that follows again has no
      // issue: the reason it gave before it recovered is no longer true.
      if (!this.live(sid, follower)) return;
      if (status.kind === "clients" || status.kind === "layout") {
        this.configure(sid, status);
        return;
      }
      if (status.kind === "following") follower.found = true;
      heard(status.kind === "following" ? "" : status.reason);
    });
    // What the follower writes to stderr is its reason only when it says
    // something: a blank line does not clear the reason it gave.
    const stderr = lineSplitter((line) => {
      if (line.trim() !== "") heard(line);
    });
    const termination = new AbortController();
    // The shutdown deadline, armed by `stop`: none until then.
    let cancelDeadline = (): void => {};
    const channel = this.launcher.launchChannel({
      ...OWNER_CONTEXT,
      signal: termination.signal,
      bin: this.host.node[0]!,
      args: [
        ...this.host.node.slice(1),
        this.host.bundle,
        "bar-window",
        ...barWindowArgv(sid, pane),
      ],
      envOverlay: { CC_CANDYBAR_SOCKET: this.host.socket },
      category: "bar-window.follower",
      heard: { stdout: stdout.push, stderr: stderr.push },
    });
    const gone = Promise.withResolvers<void>();
    const follower: Following = {
      channel,
      pane,
      ended,
      found: false,
      takenRows: null,
      logPrinted: changeLogger(this.log),
      gone: gone.promise,
      stopping: false,
      stop: () => {
        if (follower.stopping) return;
        follower.stopping = true;
        this.hide(sid);
        channel.end();
        cancelDeadline = this.clock.after(
          "window follower shutdown " + sid,
          5000,
          () => termination.abort(),
          { unref: true },
        );
      },
    };
    this.active.set(sid, follower);
    runInAction(() => this.presence.set(sid, "measuring"));
    const footer = this.measured(pane);
    this.notePrinted(sid, follower, footer);
    if (footer) channel.write(encodeHostCommand({ kind: "tmux", footer }));
    const height = this.height.get(sid);
    if (height) channel.write(encodeHostCommand(height));
    this.clock.detach(`window follower ${sid}`, async () => {
      try {
        const result = await channel.ended;
        cancelDeadline();
        stdout.end();
        stderr.end();
        if (!follower.stopping) this.hide(sid);
        this.active.delete(sid);
        if (this.closing) return;
        if (!follower.stopping && this.desired.get(sid)?.kind === "follow") {
          const closed =
            !result.ok &&
            result.reason === "non-zero" &&
            result.exitCode === SOURCE_PANE_CLOSED;
          // [LAW:no-silent-failure] What the follower last said is its cause,
          // a replaced server included; the exit code only says it closed.
          this.report(
            sid,
            reason ||
              (closed
                ? "Claude's tmux pane closed"
                : result.ok
                  ? "Window follower exited"
                  : whyFailed(result)),
          );
          const inRow = follower.found ? 1 : ended + 1;
          if (closed) this.waiting.set(sid, untimed("parked", pane, inRow));
          else this.restart(sid, pane, inRow);
        }
        this.reconcile();
      } finally {
        gone.resolve();
      }
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const wait of this.waiting.values()) wait.cancel();
    for (const follower of this.active.values()) follower.stop();
    await Promise.all(
      [...this.active.values()].map((follower) => follower.gone),
    );
    this.stopLogging();
  }
}
