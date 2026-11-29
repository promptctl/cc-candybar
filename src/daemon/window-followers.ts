import { compareStructural, observable, reaction, runInAction } from "mobx";
import { SOURCE_PANE_CLOSED } from "../bar-window/exit.js";
import { encodeHostCommand, readFollowerStatus } from "../bar-window/wire.js";
import type { WindowPlacement } from "../config/lanes.js";
import { lineSplitter } from "../renderer-interface/wire.js";
import {
  OWNER_CONTEXT,
  whyFailed,
  type Launcher,
  type Channel,
} from "../proc/launcher.js";
import type { Timekeeper } from "../time.js";
import { paneKey, type TmuxHint } from "../tmux-hint.js";
import type { DaemonLogger } from "../utils/logger.js";
import type { SessionId } from "./foundations/session-id.js";
import type { BarPaneHost } from "./lane-setup.js";
import type { PaneVisibility } from "./pane-visibility.js";

export interface WindowDemand {
  readonly pane: TmuxHint | undefined;
  readonly placement: WindowPlacement;
}

// [LAW:single-enforcer] A demand is read once: followed on its pane, or
// refused for a reason. Both what the host observes and what it starts
// come from this reading.
type Resolved =
  | {
      readonly kind: "follow";
      readonly pane: TmuxHint;
      readonly placement: WindowPlacement;
    }
  | { readonly kind: "refuse"; readonly reason: string };

// [LAW:types-are-the-program] A session whose follower ended waits: parked
// after its follower found Claude's pane gone, or until a restart is due.
// tmux numbers panes from the start in every server, so a pane id at the
// socket is Claude's pane only on the server the follower followed it on, or
// when the session itself speaks from it: `heard` is that it has since parking.
interface Parked {
  readonly kind: "parked";
  readonly pane: TmuxHint;
  readonly server: number | null;
  readonly heard: boolean;
}
type Waiting =
  | Parked
  | {
      readonly kind: "restarting";
      readonly pane: TmuxHint;
      readonly cancel: () => void;
    };

interface Following {
  readonly channel: Channel;
  readonly pane: TmuxHint;
  // The server the host first read this follower's pane on.
  server: number | null;
  readonly gone: Promise<void>;
  placement: WindowPlacement;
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
  private readonly said = observable.map<SessionId, string>();
  private readonly active = new Map<SessionId, Following>();
  private readonly waiting = new Map<SessionId, Waiting>();
  private readonly stopLogging: () => void;
  private closing = false;

  constructor(
    private readonly launcher: Pick<Launcher, "launchChannel">,
    private readonly host: BarPaneHost,
    private readonly clock: Timekeeper,
    log: DaemonLogger,
    private readonly supported: boolean,
    // The host's one observer of each tmux server: why it cannot hear one,
    // and the panes it last read there.
    private readonly servers: Pick<PaneVisibility, "loss" | "view">,
  ) {
    // [LAW:nothing-unseen] A session's window issue is logged as it changes.
    this.stopLogging = reaction(
      () =>
        new Map([...this.desired.keys()].map((s) => [s, this.issue(s) ?? ""])),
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
  // so only its own cause's resolution clears it.
  issue(session: SessionId): string | undefined {
    const want = this.desired.get(session);
    if (want === undefined) return undefined;
    if (want.kind === "refuse") return want.reason;
    const lost = this.servers.loss(want.pane.socket);
    if (lost !== undefined)
      return `The host cannot observe this tmux server: ${lost}`;
    return this.said.get(session) || undefined;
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

  // [LAW:single-enforcer] The host's one observer of a tmux server says when
  // what a follower lays out from may have moved there. A follower installs
  // nothing on the server to hear it.
  tmuxMoved(socket: string) {
    for (const [session, follower] of this.active)
      if (this.live(session, follower) && follower.pane.socket === socket)
        follower.channel.write(encodeHostCommand({ kind: "tmux" }));
  }

  // [LAW:single-enforcer] Whether Claude's pane is gone is the host's view's
  // to say. A session parked on a follower's report that its pane closed
  // follows again once the host reads that pane on the server it was
  // followed on, heard again after its socket came back.
  viewed(socket: string) {
    const view = this.servers.view(socket);
    for (const follower of this.active.values())
      if (
        follower.pane.socket === socket &&
        follower.server === null &&
        view?.panes.has(follower.pane.pane)
      )
        follower.server = view.serverPid;
    let unparked = false;
    for (const [sid, wait] of this.waiting)
      if (
        wait.kind === "parked" &&
        wait.pane.socket === socket &&
        this.lifts(wait)
      ) {
        this.waiting.delete(sid);
        unparked = true;
      }
    if (unparked) this.reconcile();
  }

  // A statusline request from the session: it is alive, in the pane its
  // request names, on whichever server answers at that socket now.
  heardFrom(session: SessionId) {
    const wait = this.waiting.get(session);
    if (wait?.kind !== "parked") return;
    const heard: Parked = { ...wait, heard: true };
    if (!this.lifts(heard)) this.waiting.set(session, heard);
    else {
      this.waiting.delete(session);
      this.reconcile();
    }
  }

  private lifts(wait: Parked): boolean {
    const view = this.servers.view(wait.pane.socket);
    return (
      view?.panes.has(wait.pane.pane) === true &&
      (wait.heard || view.serverPid === wait.server)
    );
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
    if (!want.pane)
      return {
        kind: "refuse",
        reason: "The window surface requires an attached local tmux client.",
      };
    if (!this.supported)
      return { kind: "refuse", reason: "The window surface requires macOS." };
    return { kind: "follow", pane: want.pane, placement: want.placement };
  }

  declare(desired: ReadonlyMap<SessionId, WindowDemand>) {
    // Each session's entry moves only when its own demand does, so a
    // demand elsewhere re-derives no other session's issue.
    runInAction(() => {
      for (const session of [...this.desired.keys()])
        if (!desired.has(session)) this.desired.delete(session);
      for (const [session, want] of desired) {
        const next = this.resolve(want);
        if (!compareStructural(this.desired.get(session), next))
          this.desired.set(session, next);
        if (next.kind !== "follow") this.said.delete(session);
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
        if (wait.kind === "restarting") wait.cancel();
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
      } else if (!follower.stopping && want.placement !== follower.placement) {
        follower.placement = want.placement;
        follower.channel.write(
          encodeHostCommand({ kind: "placement", value: want.placement }),
        );
      }
      if (follower.stopping) retiring.add(paneKey(follower.pane));
    }
    for (const [sid, want] of this.desired) {
      if (
        want.kind === "follow" &&
        !this.active.has(sid) &&
        !this.waiting.has(sid) &&
        !retiring.has(paneKey(want.pane))
      )
        this.start(sid, want.pane, want.placement);
    }
  }

  private start(sid: SessionId, pane: TmuxHint, placement: WindowPlacement) {
    let reason = "";
    const heard = (message: string) => {
      reason = message;
      if (this.live(sid, follower)) this.report(sid, message);
    };
    const stdout = lineSplitter((line) => {
      let status: string;
      try {
        status = readFollowerStatus(line).reason;
      } catch (e) {
        status = String(e);
      }
      heard(status);
    });
    const stderr = lineSplitter(heard);
    const termination = new AbortController();
    let cancelDeadline: (() => void) | undefined;
    const channel = this.launcher.launchChannel({
      ...OWNER_CONTEXT,
      signal: termination.signal,
      bin: this.host.node[0]!,
      args: [
        ...this.host.node.slice(1),
        this.host.bundle,
        "bar-window",
        sid,
        pane.socket,
        pane.pane,
        placement,
      ],
      envOverlay: { CC_CANDYBAR_SOCKET: this.host.socket },
      category: "bar-window.follower",
      heard: { stdout: stdout.push, stderr: stderr.push },
    });
    const gone = Promise.withResolvers<void>();
    const view = this.servers.view(pane.socket);
    const follower: Following = {
      channel,
      pane,
      server: view?.panes.has(pane.pane) ? view.serverPid : null,
      gone: gone.promise,
      placement,
      stopping: false,
      stop: () => {
        if (follower.stopping) return;
        follower.stopping = true;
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
    this.clock.detach(`window follower ${sid}`, async () => {
      try {
        const result = await channel.ended;
        cancelDeadline?.();
        stdout.end();
        stderr.end();
        this.active.delete(sid);
        if (this.closing) return;
        if (!follower.stopping && this.desired.get(sid)?.kind === "follow") {
          const closed =
            !result.ok &&
            result.reason === "non-zero" &&
            result.exitCode === SOURCE_PANE_CLOSED;
          this.report(
            sid,
            closed
              ? "Claude's tmux pane closed"
              : reason ||
                  (result.ok ? "Window follower exited" : whyFailed(result)),
          );
          const parked: Parked = {
            kind: "parked",
            pane,
            server: follower.server,
            heard: false,
          };
          // A report the host's view contradicts restarts as any exit does.
          if (closed && !this.lifts(parked)) this.waiting.set(sid, parked);
          else
            this.waiting.set(sid, {
              kind: "restarting",
              pane,
              cancel: this.clock.after(
                `window follower restart ${sid}`,
                5000,
                () => {
                  this.waiting.delete(sid);
                  this.reconcile();
                },
                { unref: true },
              ),
            });
        }
        this.reconcile();
      } finally {
        gone.resolve();
      }
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const wait of this.waiting.values())
      if (wait.kind === "restarting") wait.cancel();
    for (const follower of this.active.values()) follower.stop();
    await Promise.all(
      [...this.active.values()].map((follower) => follower.gone),
    );
    this.stopLogging();
  }
}
