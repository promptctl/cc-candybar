// A session's frames, kept flowing for whoever draws them: the follower every
// consumer of the daemon's push runs (`cc-candybar frames`, the tmux bar pane).
// One stream is one connection (src/daemon/client-frames.ts); a follower opens
// the next when one ends, including across daemon restarts. It checks the
// lane again at a slower rate while the session has disabled it.

import type { World } from "../host";
import type { Timekeeper } from "../time";
import {
  openFrameStream,
  type FrameStream,
  type StreamEnd,
} from "./client-frames";
import {
  isProtocolVersion,
  PROTOCOL_VERSION,
  type OwnerFacts,
  type Response,
} from "./foundations/protocol";
import type { Lane } from "../config/lanes";

export const RECONNECT_FIRST_MS = 250;
export const RECONNECT_MAX_MS = 2000;
// A lane the session's renderer does not select is a setting, not a fault, so
// it is asked again at a slower pace: a follower waiting for its renderer to
// be chosen costs the daemon one refusal per this.
export const SWITCHED_OFF_RETRY_MS = 5000;

type Refusal = Extract<Response, { ok: false }>;

// What moves the reconnect backoff: a frame drawn (the stream works, so the
// next failure starts over), a frame that could not be drawn (RENDER_FAILED:
// the stream works but says nothing about the next failure), a fault.
export type RetryEvent = "frame-ok" | "frame-failed" | "fault";

// [LAW:one-source-of-truth] The one step of the backoff, the wait before the
// next reopening after `event`. The native follower steps by the same cases
// (test/fixtures/frame-follow-cases.json, `backoff`).
export function nextRetryMs(retryMs: number, event: RetryEvent): number {
  switch (event) {
    case "frame-ok":
      return RECONNECT_FIRST_MS;
    case "frame-failed":
      return retryMs;
    case "fault":
      return Math.min(RECONNECT_MAX_MS, retryMs * 2);
  }
}

// [LAW:one-source-of-truth] The one reopening loop every follower of a daemon
// stream runs (frames, the bar pane, a launch's lifeline): the backoff it
// waits out, the reopening it has pending, and how a stream that stood or a
// fault moves the backoff. At most one reopening is pending; `cancel` ends it.
export interface Reopening {
  // The stream worked, or drew a frame that failed: moves the backoff.
  stood(event: Exclude<RetryEvent, "fault">): void;
  // A fault: reopens after the current wait, which then grows. Returns the
  // wait. `before` runs first, when the wait is over.
  fault(before?: () => Promise<void>): number;
  // Reopens after `ms`, leaving the backoff where it is.
  after(ms: number, before?: () => Promise<void>): void;
  cancel(): void;
}

export function reopening(
  clock: Pick<Timekeeper, "after">,
  task: string,
  open: () => void,
): Reopening {
  let retryMs = RECONNECT_FIRST_MS;
  let pending: (() => void) | null = null;
  const after = (ms: number, before?: () => Promise<void>): void => {
    pending?.();
    pending = clock.after(task, ms, async () => {
      pending = null;
      await before?.();
      open();
    });
  };
  return {
    stood: (event) => {
      retryMs = nextRetryMs(retryMs, event);
    },
    fault: (before) => {
      const wait = retryMs;
      retryMs = nextRetryMs(retryMs, "fault");
      after(wait, before);
      return wait;
    },
    after,
    cancel: () => {
      pending?.();
      pending = null;
    },
  };
}

// [LAW:effects-at-boundaries] A follower retries a recoverable end, waits
// while its lane is disabled, or exits after a permanent refusal. Activation
// remains with the statusline command that sends the session's data.
export type AfterEnd =
  | {
      readonly kind: "reconnect";
      readonly reason: string;
    }
  | { readonly kind: "off"; readonly resp: Refusal }
  | { readonly kind: "exit"; readonly reason: string };

export function afterStreamEnd(
  end: Exclude<StreamEnd, { kind: "closed-here" }>,
): AfterEnd {
  switch (end.kind) {
    case "failed":
      return {
        kind: "reconnect",
        reason: `stream failed (${end.error.message})`,
      };
    case "closed-there":
      return {
        kind: "reconnect",
        reason: "daemon closed the stream",
      };
    case "refused":
      if (end.resp.code === "SWITCHED_OFF")
        return { kind: "off", resp: end.resp };
      if (end.resp.code === "TIMEOUT")
        return {
          kind: "reconnect",
          reason: `the daemon was too busy to open the stream (${end.resp.error})`,
        };
      // [LAW:no-silent-failure] Every daemon says its version on a mismatch;
      // one that does not is a malformed reply, as the one-shot clients read
      // it (interpretResponse, client-transport.ts).
      if (end.resp.code === "VERSION_MISMATCH") {
        const { daemonV } = end.resp;
        if (!isProtocolVersion(daemonV))
          return {
            kind: "exit",
            reason: `malformed daemon response: version mismatch without the daemon's version: ${end.resp.error}`,
          };
        if (daemonV < PROTOCOL_VERSION)
          return {
            kind: "reconnect",
            reason: `the daemon is older than this client (${end.resp.error})`,
          };
      }
      return {
        kind: "exit",
        reason: `the daemon refused the stream: ${end.resp.code}: ${end.resp.error}`,
      };
  }
}

// Where a follower's news goes: each pushed frame; the lane deselected (the
// state until the next frame); a stream that ended for another reason, and
// when the next is opened; and the end of the follower, for a daemon this
// client is too old for. `beforeReconnect` runs before each reopening — the
// statusline client hands the daemon its session's data again there.
export interface FrameFollow {
  readonly frame: (resp: Response) => void;
  readonly off: (resp: Refusal) => void;
  readonly fault: (reason: string, retryMs: number) => void;
  readonly exit: (reason: string) => void;
  readonly beforeReconnect?: () => Promise<void>;
  readonly owner?: () => OwnerFacts;
}

export interface FrameFollower {
  close(): void;
}

// [LAW:no-ambient-temporal-coupling] One stream or one pending reopening at a
// time, never both: a stream's end schedules the next, and `close` cancels
// whichever is live.
export function followFrames(
  world: World,
  sockPath: string,
  sessionId: string,
  lane: Lane,
  follow: FrameFollow,
): FrameFollower {
  let stream: FrameStream | null = null;
  let closed = false;
  // A close that lands while a reopening hands the daemon the session's data
  // opens nothing after it.
  const reopen = reopening(world.clock, "frame stream reopen", () => {
    if (!closed) open();
  });
  // After a fault, which may be a daemon that restarted without the session's
  // data, it is handed again first; never after a lane deselected, which the
  // daemon answered with the data in hand.
  const refresh = async (): Promise<void> => {
    await follow.beforeReconnect?.();
  };

  const open = (): void => {
    stream = openFrameStream(
      sockPath,
      sessionId,
      lane,
      (resp) => {
        reopen.stood(resp.ok ? "frame-ok" : "frame-failed");
        follow.frame(resp);
      },
      (end) => {
        if (end.kind === "closed-here" || closed) return;
        const next = afterStreamEnd(end);
        switch (next.kind) {
          case "exit":
            follow.exit(next.reason);
            return;
          case "off":
            follow.off(next.resp);
            reopen.after(SWITCHED_OFF_RETRY_MS);
            return;
          case "reconnect":
            follow.fault(next.reason, reopen.fault(refresh));
            return;
        }
      },
      follow.owner?.(),
    );
  };

  open();
  return {
    close: () => {
      closed = true;
      reopen.cancel();
      stream?.close();
    },
  };
}
