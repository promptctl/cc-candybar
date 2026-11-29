import { observable, runInAction } from "mobx";
import { SOURCE_PANE_CLOSED } from "../bar-window/exit.js";
import { encodeHostCommand } from "../bar-window/host-command.js";
import { WindowLayout } from "../bar-window/layout.js";
import { newReservationTitle } from "../bar-window/reservation.js";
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
import { failureOf } from "./foundations/host-failure.js";
import type { SessionId } from "./foundations/session-id.js";
import type { BarPaneHost } from "./lane-setup.js";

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

interface Following {
  readonly channel: Channel;
  readonly pane: TmuxHint;
  readonly gone: Promise<void>;
  placement: WindowPlacement;
  stop: () => void;
  stopping: boolean;
}

interface Unreleased {
  readonly session: SessionId;
  readonly pane: TmuxHint;
  removing: boolean;
  reason: string;
}

// [LAW:single-enforcer] Retiring a pane's follower removes its reservation
// before another session's follower can claim that pane.
export class WindowFollowers {
  private desired: ReadonlyMap<SessionId, Resolved> = new Map();
  private readonly active = new Map<SessionId, Following>();
  // A session's issue is derived from what its follower last said, the
  // tmux servers the host cannot hear, and the reservations a gone follower
  // left that the host has yet to remove. Only its own resolution clears each.
  private readonly said = new Map<SessionId, string>();
  private readonly unheard = new Map<string, string>();
  private readonly unreleased = new Map<string, Unreleased>();
  private readonly issues = observable.map<SessionId, string>();
  private readonly waiting = new Map<
    SessionId,
    { target: string; cancelRetry?: () => void }
  >();
  private closing = false;

  constructor(
    private readonly launcher: Pick<Launcher, "launchChannel" | "launch">,
    private readonly host: BarPaneHost,
    private readonly clock: Timekeeper,
    private readonly log: DaemonLogger,
    private readonly supported: boolean,
  ) {}

  issue(session: SessionId): string | undefined {
    return this.issues.get(session);
  }

  private publish(session: SessionId) {
    const want = this.desired.get(session);
    const lost =
      want?.kind === "follow" ? this.unheard.get(want.pane.socket) : undefined;
    const left = [...this.unreleased.values()].find(
      (entry) => entry.session === session,
    );
    const reason =
      want === undefined
        ? ""
        : want.kind === "refuse"
          ? want.reason
          : lost !== undefined
            ? `The host cannot observe this tmux server: ${lost}`
            : left
              ? `Could not remove the window's reserved rows: ${left.reason}`
              : (this.said.get(session) ?? "");
    if ((this.issue(session) ?? "") === reason) return;
    runInAction(() => {
      if (reason) this.issues.set(session, reason);
      else this.issues.delete(session);
    });
    this.log(
      reason ? "warn" : "info",
      `window sid=${JSON.stringify(session)} ${reason || "ready"}`,
    );
  }

  private report(session: SessionId, reason: string) {
    this.said.set(session, reason);
    this.publish(session);
  }

  private publishOn(socket: string) {
    for (const [session, want] of this.desired)
      if (want.kind === "follow" && want.pane.socket === socket)
        this.publish(session);
  }

  private live(session: SessionId, follower: Following): boolean {
    return (
      !this.closing &&
      !follower.stopping &&
      this.active.get(session) === follower
    );
  }

  // [LAW:single-enforcer] The host's one observer of a tmux server says
  // when it read the server again. A follower installs nothing to hear it.
  tmuxRead(socket: string) {
    if (this.unheard.delete(socket)) this.publishOn(socket);
    // [LAW:single-enforcer] A retry is the clock's detached task, so what it
    // throws reaches the bar as every other detached task's does.
    for (const [title, entry] of this.unreleased)
      if (entry.pane.socket === socket)
        this.clock.detach(`window reservation ${title}`, () =>
          this.remove(title, entry),
        );
    for (const [session, follower] of this.active)
      if (this.live(session, follower) && follower.pane.socket === socket)
        follower.channel.write(encodeHostCommand({ kind: "tmux" }));
  }

  // The host's observer of a server ended. Until it reads the server again,
  // no follower there hears tmux, so each says so.
  tmuxLost(socket: string, reason: string) {
    this.unheard.set(socket, reason);
    this.publishOn(socket);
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
    const prior = this.desired;
    this.desired = new Map(
      [...desired].map(([session, want]) => [session, this.resolve(want)]),
    );
    for (const [sid, wait] of this.waiting) {
      const want = this.desired.get(sid);
      if (want?.kind !== "follow" || paneKey(want.pane) !== wait.target) {
        wait.cancelRetry?.();
        this.waiting.delete(sid);
      }
    }
    for (const session of prior.keys())
      if (this.desired.get(session)?.kind !== "follow")
        this.said.delete(session);
    const followed = this.sockets();
    for (const socket of [...this.unheard.keys()])
      if (!followed.has(socket)) this.unheard.delete(socket);
    for (const session of new Set([...prior.keys(), ...this.desired.keys()]))
      this.publish(session);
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

  // [LAW:single-enforcer] A follower's reservation does not outlive it: the
  // host removes it once the follower is gone, however the follower ended,
  // and keeps the obligation until tmux confirms it.
  private remove(title: string, entry: Unreleased): Promise<void> {
    if (entry.removing) return Promise.resolve();
    entry.removing = true;
    return new WindowLayout(this.launcher, entry.pane, title)
      .clear()
      .then(
        () => {
          this.unreleased.delete(title);
        },
        (error: unknown) => {
          const { message } = failureOf(error);
          if (entry.reason !== message)
            this.log(
              "error",
              `window sid=${JSON.stringify(entry.session)} reservation ${title} stays: ${message}`,
            );
          entry.reason = message;
        },
      )
      .finally(() => {
        entry.removing = false;
        this.publish(entry.session);
      });
  }

  private start(sid: SessionId, pane: TmuxHint, placement: WindowPlacement) {
    let reason = "";
    const heard = (message: string) => {
      reason = message;
      if (this.live(sid, follower)) this.report(sid, message);
    };
    const stdout = lineSplitter((line) => {
      try {
        const event = JSON.parse(line);
        if (event?.kind !== "issue" || typeof event.reason !== "string")
          throw new Error("invalid window status");
        heard(event.reason);
      } catch (e) {
        heard(String(e));
      }
    });
    const stderr = lineSplitter(heard);
    const termination = new AbortController();
    let cancelDeadline: (() => void) | undefined;
    const reservation = newReservationTitle();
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
        reservation,
      ],
      envOverlay: { CC_CANDYBAR_SOCKET: this.host.socket },
      category: "bar-window.follower",
      heard: { stdout: stdout.push, stderr: stderr.push },
    });
    const gone = Promise.withResolvers<void>();
    const follower: Following = {
      channel,
      pane,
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
        const left: Unreleased = {
          session: sid,
          pane,
          removing: false,
          reason: "",
        };
        this.unreleased.set(reservation, left);
        await this.remove(reservation, left);
        this.active.delete(sid);
        if (this.closing) return;
        if (!follower.stopping && this.desired.get(sid)?.kind === "follow") {
          const target = paneKey(pane);
          if (
            !result.ok &&
            result.reason === "non-zero" &&
            result.exitCode === SOURCE_PANE_CLOSED
          ) {
            this.report(sid, "Claude's tmux pane closed");
            this.waiting.set(sid, { target });
          } else {
            this.report(
              sid,
              reason ||
                (result.ok ? "Window follower exited" : whyFailed(result)),
            );
            const cancelRetry = this.clock.after(
              `window follower restart ${sid}`,
              5000,
              () => {
                this.waiting.delete(sid);
                this.reconcile();
              },
              { unref: true },
            );
            this.waiting.set(sid, { target, cancelRetry });
          }
        }
        this.reconcile();
      } finally {
        gone.resolve();
      }
    });
  }

  async close(): Promise<void> {
    this.closing = true;
    for (const wait of this.waiting.values()) wait.cancelRetry?.();
    for (const follower of this.active.values()) follower.stop();
    await Promise.all(
      [...this.active.values()].map((follower) => follower.gone),
    );
  }
}
